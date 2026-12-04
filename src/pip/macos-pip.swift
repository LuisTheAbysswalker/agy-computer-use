import Cocoa
import WebKit
import CoreGraphics
import Darwin
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import IOSurface
#endif

// Enable macOS WindowServer cursor changes for this non-activating .accessory helper process.
// Without `SetsCursorInBackground`, WindowServer silently drops all NSCursor.set() and WKWebView
// CSS cursor changes whenever NSApp.isActive == false (which is always true for a non-activating NSPanel).
// Resolved dynamically via dlopen/dlsym so future macOS SDK changes degrade gracefully without link errors.
private func enableBackgroundCursorUpdates() {
    typealias CGSConnFn = @convention(c) () -> Int32
    typealias CGSSetPropFn = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> CGError
    let candidates = [
        "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
        "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
    ]
    for path in candidates {
        guard let handle = dlopen(path, RTLD_LAZY) else { continue }
        defer { dlclose(handle) }
        guard let connPtr = dlsym(handle, "CGSMainConnectionID") ?? dlsym(handle, "_CGSDefaultConnection"),
              let setPropPtr = dlsym(handle, "CGSSetConnectionProperty") else {
            continue
        }
        let connFn = unsafeBitCast(connPtr, to: CGSConnFn.self)
        let setPropFn = unsafeBitCast(setPropPtr, to: CGSSetPropFn.self)
        let cid = connFn()
        if cid != 0 && setPropFn(cid, cid, "SetsCursorInBackground" as CFString, kCFBooleanTrue) == .success {
            return
        }
    }
}

// Native macOS always-on-top, non-activating Picture-in-Picture NSPanel for AGY Computer Use.
// Dual-engine video pipeline:
//   1. When Antigravity has macOS Screen Recording access (checked read-only via CGPreflightScreenCaptureAccess),
//      uses ScreenCaptureKit (SCStream -> IOSurface GPU layer) for silky-smooth 30–60 FPS zero-copy playback.
//   2. Otherwise (or on any SCStream error), falls back seamlessly to the Sidecar's deadline-paced JPEG stream
//      inside the transparent overlay WKWebView with zero permission prompts.
// Communicates via newline-delimited JSON on stdin/stdout and WKScriptMessageHandler "pipHost".

final class FloatingPipPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class PipHoverContainerView: NSView {
    var onHoverChange: ((Bool) -> Void)?
    var onMouseMovedInBounds: ((NSPoint) -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    private var tracking: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let old = tracking { removeTrackingArea(old) }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .mouseMoved, .cursorUpdate, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        onHoverChange?(true)
        onMouseMovedInBounds?(convert(event.locationInWindow, from: nil))
    }

    override func mouseMoved(with event: NSEvent) {
        onMouseMovedInBounds?(convert(event.locationInWindow, from: nil))
    }

    override func cursorUpdate(with event: NSEvent) {
        onMouseMovedInBounds?(convert(event.locationInWindow, from: nil))
    }

    override func mouseExited(with event: NSEvent) {
        onHoverChange?(false)
    }

    override func rightMouseDown(with event: NSEvent) {
        if let onRightClick = onRightClick {
            onRightClick(event)
            return
        }
        super.rightMouseDown(with: event)
    }
}

final class PipWebView: WKWebView {
    var onRightClick: ((NSEvent) -> Void)?

    override func rightMouseDown(with event: NSEvent) {
        if let onRightClick = onRightClick {
            onRightClick(event)
            return
        }
        super.rightMouseDown(with: event)
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        // Suppress WebKit's default "Reload" context menu; native PiP NSMenu handles right-click/Ctrl-click.
        menu.removeAllItems()
    }
}

private final class PipMenuActionBox: NSObject {
    let handler: () -> Void
    init(_ handler: @escaping () -> Void) {
        self.handler = handler
    }
}

private final class PipMenuBridge: NSObject, NSMenuDelegate {
    private var actionBoxes: [PipMenuActionBox] = []
    var onDidClose: (() -> Void)?

    func makeItem(
        title: String,
        state: NSControl.StateValue = .off,
        enabled: Bool = true,
        handler: (() -> Void)? = nil
    ) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.state = state
        item.isEnabled = enabled
        if enabled, let handler = handler {
            let box = PipMenuActionBox(handler)
            actionBoxes.append(box)
            item.target = self
            item.action = #selector(handleMenuItem(_:))
            item.representedObject = box
        }
        return item
    }

    @objc private func handleMenuItem(_ sender: NSMenuItem) {
        guard let box = sender.representedObject as? PipMenuActionBox else { return }
        box.handler()
    }

    func menuDidClose(_ menu: NSMenu) {
        onDidClose?()
    }
}

final class VideoHostView: NSView {
    let videoLayer = CALayer()

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        videoLayer.contentsGravity = .resizeAspect
        videoLayer.backgroundColor = NSColor(calibratedRed: 0.047, green: 0.055, blue: 0.078, alpha: 1.0).cgColor
        layer?.addSublayer(videoLayer)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        videoLayer.frame = bounds
        CATransaction.commit()
    }
}

#if canImport(ScreenCaptureKit)
@available(macOS 12.3, *)
final class NativeWindowStreamer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private weak var targetLayer: CALayer?
    private let stateLock = NSLock()
    private var stream: SCStream?
    private var activeWindowId: CGWindowID = 0
    private var activeFps: Int = 60
    private var autoFpsMode: Bool = true
    private var activeExpanded: Bool = false
    private var activeMaxEdge: CGFloat = 960
    private var wantVirtualCursor: Bool = true
    private var compositingNativeCursor: Bool = false
    private var activeDisplayFrame: CGRect = .zero
    private var sourceWindowFrame: CGRect = .zero
    private var sourceWindowSize: CGSize = .zero
    private var sourceScaleFactor: CGFloat = 2.0
    private var isStarting: Bool = false
    private var paused: Bool = false
    private var deliveredFirstFrame: Bool = false
    private var streamEpoch: Int = 0
    private var lastLowPowerCheckAt: TimeInterval = 0
    private var lastResizeReconfigAt: TimeInterval = 0
    private var lastWindowFrameCheckAt: TimeInterval = 0
    private var pendingResizeWork: DispatchWorkItem?
    private var pendingSourceSize: CGSize? = nil
    private var pendingSourceScale: CGFloat? = nil
    private let outputQueue = DispatchQueue(label: "agy.cu.pip.sck", qos: .userInteractive)

    var onStateChange: ((Bool, Int, Bool) -> Void)?
    var onSourceSizeChange: ((CGSize) -> Void)?

    init(targetLayer: CALayer) {
        self.targetLayer = targetLayer
        super.init()
    }

    static func hasPermission() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    func setPaused(_ next: Bool) {
        stateLock.lock()
        paused = next
        stateLock.unlock()
    }

    private func readSnapshot() -> (paused: Bool, deliveredFirstFrame: Bool, epoch: Int, fps: Int) {
        stateLock.lock()
        defer { stateLock.unlock() }
        return (paused, deliveredFirstFrame, streamEpoch, activeFps)
    }

    private func computeOutputSize(sourceSize: CGSize, scaleFactor: CGFloat, maxEdge: CGFloat) -> (Int, Int) {
        let sf = max(1.0, min(3.0, scaleFactor))
        let srcW = max(64, sourceSize.width * sf)
        let srcH = max(64, sourceSize.height * sf)
        let scale = min(1.0, maxEdge / max(srcW, srcH))
        let outW = max(64, Int((srcW * scale).rounded()) & ~1)
        let outH = max(64, Int((srcH * scale).rounded()) & ~1)
        return (outW, outH)
    }

    private func buildStreamConfiguration(width: Int, height: Int, fps: Int, sourceRect: CGRect? = nil) -> SCStreamConfiguration {
        let cfg = SCStreamConfiguration()
        cfg.width = width
        cfg.height = height
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))
        cfg.queueDepth = 3
        cfg.showsCursor = false
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.scalesToFit = true
        // Suppress macOS WindowServer drop-shadow compositing in both single-window and display-filtered
        // captures. Without `ignoreShadowsDisplay = true`, WindowServer composites the target window's
        // ~16pt inner shadow-cutout rectangle directly through macOS Liquid Glass / translucent controls
        // (e.g. Calculator keypad buttons), producing a bright rectangular perimeter mask that flashes
        // on repaints. Suppressing single-window shadows also removes transparent drop-shadow margin
        // padding in desktopIndependentWindow fallback captures.
        if #available(macOS 14.0, *) {
            cfg.ignoreShadowsSingleWindow = true
            cfg.ignoreShadowsDisplay = true
        }
        if let sr = sourceRect, sr.width > 16, sr.height > 16 {
            cfg.sourceRect = sr
        }
        if #available(macOS 13.0, *) {
            cfg.capturesAudio = false
        }
        return cfg
    }

    private func findCuaOverlayWindows(in content: SCShareableContent, for display: SCDisplay) -> [SCWindow] {
        return content.windows.filter { w in
            let name = (w.owningApplication?.applicationName ?? "").lowercased()
            let bid = (w.owningApplication?.bundleIdentifier ?? "").lowercased()
            guard name.contains("cua") || bid.contains("cua") else { return false }
            guard (w.title ?? "").isEmpty else { return false }
            guard w.frame.width >= display.frame.width * 0.9,
                  w.frame.height >= display.frame.height * 0.9,
                  w.frame.intersects(display.frame) else { return false }
            return true
        }
    }

    private func computeDisplayLocalSourceRect(windowFrame: CGRect, displayFrame: CGRect) -> CGRect? {
        guard windowFrame.width > 16, windowFrame.height > 16,
              displayFrame.width > 16, displayFrame.height > 16 else { return nil }
        let inter = windowFrame.intersection(displayFrame)
        guard !inter.isNull,
              inter.width >= windowFrame.width * 0.92,
              inter.height >= windowFrame.height * 0.92 else {
            return nil
        }
        let lx = max(0, min(displayFrame.width - 16, windowFrame.origin.x - displayFrame.origin.x))
        let ly = max(0, min(displayFrame.height - 16, windowFrame.origin.y - displayFrame.origin.y))
        let lw = min(windowFrame.width, displayFrame.width - lx)
        let lh = min(windowFrame.height, displayFrame.height - ly)
        guard lw > 16, lh > 16 else { return nil }
        return CGRect(x: lx, y: ly, width: lw, height: lh)
    }

    private func queryCurrentWindowBounds(_ wid: CGWindowID) -> CGRect? {
        guard wid > 0,
              let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], wid) as? [[String: Any]],
              let first = list.first,
              let boundsDict = first[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary),
              rect.width > 16, rect.height > 16 else {
            return nil
        }
        return rect
    }

    private func estimateScaleFactor(forWindowFrame frame: CGRect) -> CGFloat {
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 900
        let appKitCenter = NSPoint(x: frame.midX, y: primaryHeight - frame.midY)
        for screen in NSScreen.screens {
            if screen.frame.contains(appKitCenter) {
                return max(1.0, min(3.0, screen.backingScaleFactor))
            }
        }
        return max(1.0, min(3.0, NSScreen.main?.backingScaleFactor ?? 2.0))
    }

    private func computeAutoGear() -> Int {
        if ProcessInfo.processInfo.thermalState == .serious || ProcessInfo.processInfo.thermalState == .critical {
            return 20
        }
        if ProcessInfo.processInfo.isLowPowerModeEnabled {
            return 30
        }
        return 60
    }

    func start(
        windowId: CGWindowID,
        fps: Int,
        autoFps: Bool,
        expanded: Bool,
        includeVirtualCursor: Bool = true,
        maxEdge desiredEdge: CGFloat? = nil
    ) {
        let clampedFps = autoFps ? computeAutoGear() : max(1, min(60, fps))
        let targetMaxEdge = max(480, min(2400, desiredEdge ?? (expanded ? 1920 : 960)))
        guard windowId > 0, Self.hasPermission() else {
            stop()
            return
        }
        if (stream != nil || isStarting), activeWindowId == windowId {
            let edgeChanged = abs(activeMaxEdge - targetMaxEdge) >= 96
            let fpsChanged = activeFps != clampedFps
            let autoChanged = autoFpsMode != autoFps
            let expChanged = activeExpanded != expanded
            let cursorChanged = wantVirtualCursor != includeVirtualCursor
            if !edgeChanged && !fpsChanged && !autoChanged && !expChanged && !cursorChanged {
                return
            }
            // Zero-flash in-place reconfiguration when tracking the same window across expand/resize/FPS changes
            // (virtual cursor toggle requires rebuilding SCContentFilter to add/remove CuaDriver overlay layer).
            if !cursorChanged, let existingStream = stream, sourceWindowSize.width > 16, sourceWindowSize.height > 16 {
                stateLock.lock()
                activeFps = clampedFps
                autoFpsMode = autoFps
                activeExpanded = expanded
                activeMaxEdge = targetMaxEdge
                let currentEpoch = streamEpoch
                let hasDelivered = deliveredFirstFrame
                stateLock.unlock()
                reconfigureStreamGeometry(existingStream, epoch: currentEpoch)
                if hasDelivered && (fpsChanged || autoChanged) {
                    onStateChange?(true, clampedFps, compositingNativeCursor)
                }
                return
            }
        }

        stopInternal(notifyFallback: false)
        stateLock.lock()
        streamEpoch += 1
        let myEpoch = streamEpoch
        activeWindowId = windowId
        activeFps = clampedFps
        autoFpsMode = autoFps
        activeExpanded = expanded
        activeMaxEdge = targetMaxEdge
        wantVirtualCursor = includeVirtualCursor
        compositingNativeCursor = false
        deliveredFirstFrame = false
        stateLock.unlock()
        isStarting = true
        lastLowPowerCheckAt = ProcessInfo.processInfo.systemUptime
        lastResizeReconfigAt = 0
        lastWindowFrameCheckAt = 0

        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { [weak self] content, error in
            guard let self = self else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self = self, myEpoch == self.readSnapshot().epoch else { return }
                self.isStarting = false
                guard error == nil,
                      let shareable = content,
                      let win = shareable.windows.first(where: { $0.windowID == windowId }) else {
                    self.activeWindowId = 0
                    self.onStateChange?(false, 0, false)
                    return
                }

                self.sourceWindowFrame = win.frame
                self.sourceWindowSize = win.frame.size
                self.sourceScaleFactor = self.estimateScaleFactor(forWindowFrame: win.frame)
                self.onSourceSizeChange?(win.frame.size)
                let (outW, outH) = self.computeOutputSize(
                    sourceSize: win.frame.size,
                    scaleFactor: self.sourceScaleFactor,
                    maxEdge: targetMaxEdge
                )

                var filter = SCContentFilter(desktopIndependentWindow: win)
                var compositeRect: CGRect? = nil
                var useComposite = false
                var matchedDisplayFrame: CGRect = .zero

                if #available(macOS 14.0, *), includeVirtualCursor, win.isOnScreen {
                    let center = CGPoint(x: win.frame.midX, y: win.frame.midY)
                    if let display = shareable.displays.first(where: { $0.frame.contains(center) }) ?? shareable.displays.first {
                        let cuaOverlays = self.findCuaOverlayWindows(in: shareable, for: display)
                        if !cuaOverlays.isEmpty,
                           let localRect = self.computeDisplayLocalSourceRect(windowFrame: win.frame, displayFrame: display.frame) {
                            filter = SCContentFilter(display: display, including: [win] + cuaOverlays)
                            compositeRect = localRect
                            matchedDisplayFrame = display.frame
                            useComposite = true
                        }
                    }
                }

                self.compositingNativeCursor = useComposite
                self.activeDisplayFrame = matchedDisplayFrame
                let cfg = self.buildStreamConfiguration(
                    width: outW,
                    height: outH,
                    fps: clampedFps,
                    sourceRect: compositeRect
                )

                let nextStream = SCStream(filter: filter, configuration: cfg, delegate: self)
                do {
                    try nextStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.outputQueue)
                } catch {
                    self.activeWindowId = 0
                    self.compositingNativeCursor = false
                    self.onStateChange?(false, 0, false)
                    return
                }

                self.stream = nextStream
                nextStream.startCapture { [weak self] startErr in
                    guard let self = self else { return }
                    if startErr != nil {
                        DispatchQueue.main.async {
                            guard myEpoch == self.readSnapshot().epoch else { return }
                            self.stop()
                        }
                    }
                }
            }
        }
    }

    func stop() {
        stopInternal(notifyFallback: true)
    }

    private func stopInternal(notifyFallback: Bool) {
        stateLock.lock()
        streamEpoch += 1
        let wasActive = deliveredFirstFrame
        deliveredFirstFrame = false
        stateLock.unlock()
        isStarting = false
        pendingResizeWork?.cancel()
        pendingResizeWork = nil
        pendingSourceSize = nil
        pendingSourceScale = nil
        let prev = stream
        stream = nil
        activeWindowId = 0
        compositingNativeCursor = false
        activeDisplayFrame = .zero
        sourceWindowFrame = .zero
        sourceWindowSize = .zero
        sourceScaleFactor = 2.0

        if let s = prev {
            s.stopCapture { _ in }
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        targetLayer?.contents = nil
        CATransaction.commit()

        if notifyFallback || wasActive {
            onStateChange?(false, 0, false)
        }
    }

    private func reconfigureStreamGeometry(_ stream: SCStream, epoch myEpoch: Int) {
        let (outW, outH) = computeOutputSize(
            sourceSize: sourceWindowSize,
            scaleFactor: sourceScaleFactor,
            maxEdge: activeMaxEdge
        )
        let sourceRect = compositingNativeCursor
            ? computeDisplayLocalSourceRect(windowFrame: sourceWindowFrame, displayFrame: activeDisplayFrame)
            : nil
        let freshCfg = buildStreamConfiguration(width: outW, height: outH, fps: activeFps, sourceRect: sourceRect)
        stream.updateConfiguration(freshCfg) { [weak self] updateErr in
            guard updateErr != nil, let self = self else { return }
            DispatchQueue.main.async {
                guard myEpoch == self.readSnapshot().epoch, self.stream === stream else { return }
                self.stop()
            }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        let snap = readSnapshot()
        // Allow exactly one hydration frame when resuming a stopped stream while paused (e.g. Cmd+Tab return),
        // then drop all subsequent frames until unpaused so the paused preview never shows a blank box.
        guard type == .screen, !(snap.paused && snap.deliveredFirstFrame), sampleBuffer.isValid else { return }
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let firstAtt = attachments.first,
              let statusRaw = firstAtt[.status] as? Int,
              let status = SCFrameStatus(rawValue: statusRaw),
              status == .complete else {
            return
        }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer),
              let surfaceRef = CVPixelBufferGetIOSurface(pixelBuffer)?.takeUnretainedValue() else {
            return
        }

        var liveContentSize: CGSize? = nil
        if let rectDict = firstAtt[.contentRect] as? NSDictionary,
           let rect = CGRect(dictionaryRepresentation: rectDict as CFDictionary),
           rect.width > 16, rect.height > 16 {
            liveContentSize = rect.size
        }
        let liveScale: CGFloat? = (firstAtt[.scaleFactor] as? NSNumber).map { CGFloat($0.doubleValue) }

        let myEpoch = snap.epoch
        let fps = snap.fps
        // Retain pixelBuffer through layer commit so SCStream cannot recycle its IOSurface backing mid-transaction.
        DispatchQueue.main.async { [weak self] in
            defer { _ = pixelBuffer }
            guard let self = self else { return }
            let liveSnap = self.readSnapshot()
            guard myEpoch == liveSnap.epoch, self.stream === stream else { return }
            if liveSnap.paused && liveSnap.deliveredFirstFrame { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            self.targetLayer?.contents = surfaceRef
            CATransaction.commit()

            let uptime = ProcessInfo.processInfo.systemUptime

            if !liveSnap.deliveredFirstFrame {
                self.stateLock.lock()
                self.deliveredFirstFrame = true
                self.stateLock.unlock()
                self.onStateChange?(true, fps, self.compositingNativeCursor)
                return
            }

            // Track live window movement/resizing when compositing display-cropped target + CuaDriver cursor overlay.
            if self.compositingNativeCursor && uptime - self.lastWindowFrameCheckAt >= 0.25 {
                self.lastWindowFrameCheckAt = uptime
                if let liveFrame = self.queryCurrentWindowBounds(self.activeWindowId) {
                    let moved = abs(liveFrame.origin.x - self.sourceWindowFrame.origin.x) > 1.5 ||
                        abs(liveFrame.origin.y - self.sourceWindowFrame.origin.y) > 1.5
                    let resized = abs(liveFrame.width - self.sourceWindowFrame.width) > 2.0 ||
                        abs(liveFrame.height - self.sourceWindowFrame.height) > 2.0
                    if moved || resized {
                        if self.computeDisplayLocalSourceRect(windowFrame: liveFrame, displayFrame: self.activeDisplayFrame) != nil {
                            self.sourceWindowFrame = liveFrame
                            if resized {
                                self.sourceWindowSize = liveFrame.size
                                self.onSourceSizeChange?(liveFrame.size)
                            }
                            self.lastResizeReconfigAt = uptime
                            self.reconfigureStreamGeometry(stream, epoch: myEpoch)
                        } else {
                            // Window moved to another display or partially off-screen: rebuild filter cleanly.
                            self.start(
                                windowId: self.activeWindowId,
                                fps: self.activeFps,
                                autoFps: self.autoFpsMode,
                                expanded: self.activeExpanded,
                                includeVirtualCursor: self.wantVirtualCursor,
                                maxEdge: self.activeMaxEdge
                            )
                            return
                        }
                    }
                }
            }

            // Live target window resize / display scale tracking: keep SCStream output crisp without distortion.
            // Never mutate sourceWindowSize/sourceScaleFactor before passing the throttle gate so continuous drags
            // always reconfigure to the final dimensions once the throttle window elapses.
            if let liveSize = liveContentSize {
                let diverges = abs(liveSize.width - self.sourceWindowSize.width) > 12 ||
                    abs(liveSize.height - self.sourceWindowSize.height) > 12
                self.pendingSourceSize = diverges ? liveSize : nil
            }
            if let sf = liveScale, sf >= 0.5 {
                let diverges = abs(sf - self.sourceScaleFactor) > 0.1
                self.pendingSourceScale = diverges ? sf : nil
            }
            let needsReconfig = self.pendingSourceSize != nil || self.pendingSourceScale != nil
            if needsReconfig && uptime - self.lastResizeReconfigAt >= 0.35 {
                self.pendingResizeWork?.cancel()
                self.pendingResizeWork = nil
                if let pendingSz = self.pendingSourceSize {
                    self.sourceWindowSize = pendingSz
                    self.pendingSourceSize = nil
                    self.onSourceSizeChange?(pendingSz)
                }
                if let pendingSf = self.pendingSourceScale {
                    self.sourceScaleFactor = pendingSf
                    self.pendingSourceScale = nil
                }
                self.lastResizeReconfigAt = uptime
                self.reconfigureStreamGeometry(stream, epoch: myEpoch)
            } else if needsReconfig {
                if self.pendingResizeWork == nil {
                    let delay = max(0.05, 0.35 - (uptime - self.lastResizeReconfigAt))
                    let work = DispatchWorkItem { [weak self] in
                        guard let self = self,
                              myEpoch == self.readSnapshot().epoch,
                              self.stream === stream else { return }
                        self.pendingResizeWork = nil
                        var changed = false
                        if let sz = self.pendingSourceSize {
                            self.pendingSourceSize = nil
                            if abs(sz.width - self.sourceWindowSize.width) > 12 ||
                                abs(sz.height - self.sourceWindowSize.height) > 12 {
                                self.sourceWindowSize = sz
                                self.onSourceSizeChange?(sz)
                                changed = true
                            }
                        }
                        if let sf = self.pendingSourceScale {
                            self.pendingSourceScale = nil
                            if sf >= 0.5, abs(sf - self.sourceScaleFactor) > 0.1 {
                                self.sourceScaleFactor = sf
                                changed = true
                            }
                        }
                        guard changed else { return }
                        self.lastResizeReconfigAt = ProcessInfo.processInfo.systemUptime
                        self.reconfigureStreamGeometry(stream, epoch: myEpoch)
                    }
                    self.pendingResizeWork = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
                }
            } else if self.pendingResizeWork != nil {
                self.pendingResizeWork?.cancel()
                self.pendingResizeWork = nil
            }

            if self.autoFpsMode && uptime - self.lastLowPowerCheckAt >= 4.0 {
                self.lastLowPowerCheckAt = uptime
                let desired = self.computeAutoGear()
                if desired != self.activeFps {
                    self.stateLock.lock()
                    self.activeFps = desired
                    self.stateLock.unlock()
                    self.reconfigureStreamGeometry(stream, epoch: myEpoch)
                    self.onStateChange?(true, desired, self.compositingNativeCursor)
                }
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.stream === stream else { return }
            self.stop()
        }
    }
}
#endif

final class PipController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private static let ghostModeDefaultsKey = "agyPipGhostMode"
    private static let ghostRestAlpha: CGFloat = 0.55

    private var panel: FloatingPipPanel!
    private var videoHostView: VideoHostView!
    private var videoLayer: CALayer { videoHostView.videoLayer }
    private var webView: PipWebView!
    private var webViewLoaded: Bool = false
    private var pendingCursorJson: String? = nil
    private var currentUrl: String = ""
    private var currentWindowId: CGWindowID = 0
    private var currentFps: Int = 60
    private var activeNativeFps: Int = 60
    private var currentAutoFps: Bool = true
    private var nativeStreamActive: Bool = false
    private var nativeCursorComposited: Bool = false
    private var nativePaused: Bool = false
    private var logicallyVisible: Bool = false
    private var onlyWhenHostActive: Bool = true
    private var virtualCursorEnabled: Bool = true
    private var pinnedOverride: Bool = false
    private var ghostMode: Bool = false
    private var isMenuOpen: Bool = false
    private var activeMenu: NSMenu? = nil
    private var activeMenuBridge: PipMenuBridge? = nil
    private var cachedContextMenuBody: [String: Any]? = nil
    private var pendingContextMenuPoint: NSPoint? = nil
    private var contextMenuRequestEpoch: Int = 0
    private var hostBundleId: String = "com.google.antigravity"
    private var expanded: Bool = false
    private var compactSize: NSSize = NSSize(width: 276, height: 184)
    private var targetAspect: CGFloat = 0
    private var lastSizePreset: String = "medium"
    private var lastCorner: String = "top-left"
    private var lastConfiguredCorner: String = "top-left"
    private var lastAnchorRect: NSRect? = nil
    private var savedCompactOrigin: NSPoint? = nil
    private var userHasDragged: Bool = false
    private var userHasResized: Bool = false
    private var programmaticMoveDepth: Int = 0
    private var isProgrammaticMove: Bool { programmaticMoveDepth > 0 }
    private var isUserDragging: Bool = false
    private var dragStartMouse: NSPoint = .zero
    private var dragStartOrigin: NSPoint = .zero
    private var dragMovedEnough: Bool = false
    private var isUserResizing: Bool = false
    private var resizeStartMouse: NSPoint = .zero
    private var resizeStartFrame: NSRect = .zero
    private var currentCursorKind: String = "default"
    private var pointerInsidePanel: Bool = false
    private var needsFreshCursorCommit: Bool = false
    private var pointerHitRects: [CGRect] = []
    private var resizeHitRects: [CGRect] = []
    private var lastJsPointerSentAt: TimeInterval = 0
    private var pendingJsPointerCss: CGPoint? = nil
    private var pendingJsPointerWork: DispatchWorkItem? = nil
    private var hoverExitWatchdog: Timer? = nil

    private func desiredPanelAlpha() -> CGFloat {
        if !ghostMode { return 1.0 }
        if pointerInsidePanel || isUserDragging || isUserResizing || isMenuOpen {
            return 1.0
        }
        return Self.ghostRestAlpha
    }

    private func updateRestingOpacity(animated: Bool = true) {
        guard logicallyVisible, let panel = panel, panel.isVisible else { return }
        let target = desiredPanelAlpha()
        if abs(panel.alphaValue - target) < 0.01 { return }
        if animated {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.18
                panel.animator().alphaValue = target
            }
        } else {
            panel.alphaValue = target
        }
    }

    private func setGhostMode(_ next: Bool, syncToJs: Bool = true, notifyMenuAction: Bool = false) {
        let changed = ghostMode != next
        ghostMode = next
        UserDefaults.standard.set(ghostMode, forKey: Self.ghostModeDefaultsKey)
        updateRestingOpacity(animated: true)
        if syncToJs {
            notifyJs("window.__agyPipSync && window.__agyPipSync({ ghostMode: \(ghostMode ? "true" : "false") })")
        }
        if notifyMenuAction {
            dispatchMenuActionToJs("toggleGhostMode", payload: ["enabled": ghostMode])
        }
        if changed {
            emit(["event": "ghostMode", "enabled": ghostMode])
        }
    }

    private func reconcileHoverAndOpacity() {
        guard !isUserDragging && !isUserResizing && !isMenuOpen else { return }
        if let localPt = currentLocalMousePoint() {
            markPointerInsidePanel()
            needsFreshCursorCommit = true
            applyDesiredCursor(at: localPt, forceCommit: true)
            notifyJs("window.__agyPipHover && window.__agyPipHover(true)")
        } else if pointerInsidePanel {
            handlePointerExitedPanel()
        } else {
            updateRestingOpacity(animated: true)
        }
    }

    private func stopHoverExitWatchdog() {
        hoverExitWatchdog?.invalidate()
        hoverExitWatchdog = nil
    }

    private func startHoverExitWatchdog() {
        guard hoverExitWatchdog == nil, !isMenuOpen else { return }
        // Non-activating NSPanel / WKWebView can drop NSTrackingArea.mouseExited on fast flicks,
        // screenshot hotkeys, or frame animations. Poll mouseLocation at 120ms ONLY while hovered
        // (zero timers at rest) so PiP is guaranteed to return to resting quiet state promptly.
        let timer = Timer(timeInterval: 0.12, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if self.isUserDragging || self.isUserResizing || self.isMenuOpen { return }
            guard let panel = self.panel, panel.isVisible,
                  NSPointInRect(NSEvent.mouseLocation, panel.frame) else {
                self.handlePointerExitedPanel()
                return
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        hoverExitWatchdog = timer
    }

    private func markPointerInsidePanel() {
        pointerInsidePanel = true
        if !isMenuOpen {
            startHoverExitWatchdog()
        }
        updateRestingOpacity(animated: true)
    }

    private func handlePointerExitedPanel() {
        if isMenuOpen { return }
        stopHoverExitWatchdog()
        cancelPendingJsPointer()
        let wasInside = pointerInsidePanel
        pointerInsidePanel = false
        currentCursorKind = "default"
        needsFreshCursorCommit = false
        if wasInside {
            NSCursor.arrow.set()
            notifyJs("window.__agyPipHover && window.__agyPipHover(false)")
        }
        updateRestingOpacity(animated: true)
    }

    private func cancelPendingJsPointer() {
        pendingJsPointerWork?.cancel()
        pendingJsPointerWork = nil
        pendingJsPointerCss = nil
    }

    private func pushPointerMoveToJs(localPoint: NSPoint, immediate: Bool = false) {
        guard pointerInsidePanel, !isUserDragging, !isUserResizing,
              let bounds = panel?.contentView?.bounds, bounds.width > 0, bounds.height > 0 else {
            return
        }
        let cssPt = CGPoint(x: localPoint.x, y: bounds.height - localPoint.y)
        let now = ProcessInfo.processInfo.systemUptime
        if immediate || now - lastJsPointerSentAt >= 0.016 {
            cancelPendingJsPointer()
            lastJsPointerSentAt = now
            let rx = (cssPt.x * 10).rounded() / 10
            let ry = (cssPt.y * 10).rounded() / 10
            notifyJs("window.__agyPipPointerMove && window.__agyPipPointerMove(\(rx),\(ry))")
            return
        }
        pendingJsPointerCss = cssPt
        if pendingJsPointerWork == nil {
            let delay = max(0.004, 0.018 - (now - lastJsPointerSentAt))
            let work = DispatchWorkItem { [weak self] in
                guard let self = self else { return }
                self.pendingJsPointerWork = nil
                guard self.pointerInsidePanel, !self.isUserDragging, !self.isUserResizing,
                      let pt = self.pendingJsPointerCss else { return }
                self.pendingJsPointerCss = nil
                self.lastJsPointerSentAt = ProcessInfo.processInfo.systemUptime
                let rx = (pt.x * 10).rounded() / 10
                let ry = (pt.y * 10).rounded() / 10
                self.notifyJs("window.__agyPipPointerMove && window.__agyPipPointerMove(\(rx),\(ry))")
            }
            pendingJsPointerWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        }
    }

    private func parseHitRects(_ raw: Any?) -> [CGRect] {
        guard let arr = raw as? [[String: Any]] else { return [] }
        var out: [CGRect] = []
        out.reserveCapacity(arr.count)
        for item in arr {
            guard let x = (item["x"] as? NSNumber)?.doubleValue,
                  let y = (item["y"] as? NSNumber)?.doubleValue,
                  let w = (item["w"] as? NSNumber)?.doubleValue,
                  let h = (item["h"] as? NSNumber)?.doubleValue,
                  w > 1, h > 1 else {
                continue
            }
            out.append(CGRect(x: x, y: y, width: w, height: h))
        }
        return out
    }

    private func currentLocalMousePoint() -> NSPoint? {
        guard let panel = panel, panel.isVisible else { return nil }
        let mouse = NSEvent.mouseLocation
        guard NSPointInRect(mouse, panel.frame) else { return nil }
        return NSPoint(x: mouse.x - panel.frame.origin.x, y: mouse.y - panel.frame.origin.y)
    }

    private func isPointInResizeGrip(_ pt: NSPoint) -> Bool {
        guard let bounds = panel?.contentView?.bounds, bounds.width > 0, bounds.height > 0 else {
            return false
        }
        return pt.x >= bounds.width - 28 && pt.y <= 28
    }

    private func resolveCursorKind(at localPoint: NSPoint?) -> String {
        if isUserResizing { return "nwse-resize" }
        if isUserDragging { return "grabbing" }
        if let pt = localPoint, let bounds = panel?.contentView?.bounds, bounds.width > 0, bounds.height > 0 {
            // Convert AppKit bottom-left coordinates into WebKit/CSS top-left viewport coordinates.
            let cssPt = CGPoint(x: pt.x, y: bounds.height - pt.y)
            // Control buttons (.pip-hover-controls z-index:25) sit above .pip-resize-grip (z-index:20),
            // so pointer hit-regions must take precedence on narrow portrait windows (e.g. 149x264).
            if pointerHitRects.contains(where: { $0.contains(cssPt) }) {
                return "pointer"
            }
            if !resizeHitRects.isEmpty {
                if resizeHitRects.contains(where: { $0.contains(cssPt) }) {
                    return "nwse-resize"
                }
            } else {
                if pointerHitRects.isEmpty {
                    let barW: CGFloat = bounds.width <= 176 ? 120 : (bounds.width <= 248 ? 140 : 196)
                    let fallbackBar = CGRect(
                        x: max(0, (bounds.width - barW) / 2),
                        y: max(0, bounds.height - 44),
                        width: barW,
                        height: 36
                    )
                    if fallbackBar.contains(cssPt) {
                        return "pointer"
                    }
                }
                if isPointInResizeGrip(pt) {
                    return "nwse-resize"
                }
            }
            return "grab"
        }
        return currentCursorKind
    }

    private func commitCursor(_ kind: String, forceCommit: Bool = false) {
        let desired = cursorForKind(kind)
        // AppKit skips CGS IPC when NSCursor.current === desired, even if another foreground app
        // changed the global WindowServer cursor while this background helper was idle.
        if forceCommit && desired !== NSCursor.arrow && NSCursor.current === desired {
            NSCursor.arrow.set()
        }
        desired.set()
    }

    private func applyDesiredCursor(at localPoint: NSPoint? = nil, forceCommit: Bool = false) {
        guard pointerInsidePanel || isUserDragging || isUserResizing else { return }
        let resolvedPoint = localPoint ?? currentLocalMousePoint()
        let prevKind = currentCursorKind
        let effectiveKind = resolveCursorKind(at: resolvedPoint)
        currentCursorKind = effectiveKind
        let shouldForce = forceCommit || needsFreshCursorCommit
        needsFreshCursorCommit = false
        commitCursor(effectiveKind, forceCommit: shouldForce)
        if let pt = resolvedPoint, pointerInsidePanel, !isUserDragging, !isUserResizing {
            pushPointerMoveToJs(localPoint: pt, immediate: effectiveKind != prevKind || shouldForce)
        }
    }

    private func resetCursorIfOwned() {
        let owned = pointerInsidePanel || isUserDragging || isUserResizing
        stopHoverExitWatchdog()
        cancelPendingJsPointer()
        pointerInsidePanel = false
        isUserDragging = false
        dragMovedEnough = false
        isUserResizing = false
        currentCursorKind = "default"
        needsFreshCursorCommit = false
        if owned {
            NSCursor.arrow.set()
            notifyJs("window.__agyPipHover && window.__agyPipHover(false)")
        }
    }

    private static let fallbackResizeCursor: NSCursor = {
        let size = NSSize(width: 16, height: 16)
        let img = NSImage(size: size, flipped: false) { _ in
            NSColor.black.withAlphaComponent(0.65).setStroke()
            let bg = NSBezierPath()
            bg.lineWidth = 3.2
            bg.lineCapStyle = .round
            bg.move(to: NSPoint(x: 3.5, y: 12.5))
            bg.line(to: NSPoint(x: 12.5, y: 3.5))
            bg.stroke()

            NSColor.white.setStroke()
            let fg = NSBezierPath()
            fg.lineWidth = 1.6
            fg.lineCapStyle = .round
            fg.move(to: NSPoint(x: 3.5, y: 12.5))
            fg.line(to: NSPoint(x: 12.5, y: 3.5))
            fg.move(to: NSPoint(x: 3.5, y: 8.5))
            fg.line(to: NSPoint(x: 3.5, y: 12.5))
            fg.line(to: NSPoint(x: 7.5, y: 12.5))
            fg.move(to: NSPoint(x: 8.5, y: 3.5))
            fg.line(to: NSPoint(x: 12.5, y: 3.5))
            fg.line(to: NSPoint(x: 12.5, y: 7.5))
            fg.stroke()
            return true
        }
        return NSCursor(image: img, hotSpot: NSPoint(x: 8, y: 8))
    }()

    private func cursorForKind(_ kind: String) -> NSCursor {
        switch kind {
        case "pointer":
            return .pointingHand
        case "nwse-resize":
            if #available(macOS 15.0, *) {
                return NSCursor.frameResize(position: .bottomRight, directions: .all)
            }
            return Self.fallbackResizeCursor
        case "grab":
            return .openHand
        case "grabbing":
            return .closedHand
        default:
            return .arrow
        }
    }

    #if canImport(ScreenCaptureKit)
    private var nativeStreamerAny: AnyObject? = nil
    #endif

    func emit(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
              var line = String(data: data, encoding: .utf8) else { return }
        line.append("\n")
        FileHandle.standardOutput.write(Data(line.utf8))
    }

    private func hasNativeScreenAccess() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    private func isHostAppActive() -> Bool {
        if pinnedOverride || !onlyWhenHostActive { return true }
        guard let front = NSWorkspace.shared.frontmostApplication else { return true }
        if front.processIdentifier == ProcessInfo.processInfo.processIdentifier {
            return true
        }
        if let bid = front.bundleIdentifier?.lowercased() {
            if bid == hostBundleId.lowercased() || bid.contains("antigravity") {
                return true
            }
        }
        if let name = front.localizedName?.lowercased(), name.contains("antigravity") {
            return true
        }
        return false
    }

    private func syncHostActivationVisibility() {
        guard logicallyVisible else { return }
        if isHostAppActive() {
            let targetAlpha = desiredPanelAlpha()
            if !panel.isVisible || abs(panel.alphaValue - targetAlpha) > 0.02 {
                panel.alphaValue = targetAlpha
                panel.orderFrontRegardless()
            }
            syncNativeStream()
            notifyJs("window.__agyPipSync && window.__agyPipSync({ hidden: false, nativeStream: \(nativeStreamActive ? "true" : "false"), nativeFps: \(activeNativeFps), ghostMode: \(ghostMode ? "true" : "false") })")
        } else {
            if isMenuOpen {
                activeMenu?.cancelTracking()
                isMenuOpen = false
            }
            stopNativeStream()
            resetCursorIfOwned()
            if panel.isVisible {
                panel.orderOut(nil)
            }
            notifyJs("window.__agyPipSync && window.__agyPipSync({ hidden: true, nativeStream: false })")
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        ghostMode = UserDefaults.standard.bool(forKey: Self.ghostModeDefaultsKey)
        enableBackgroundCursorUpdates()
        buildPanel()
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.syncHostActivationVisibility()
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didHideApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.syncHostActivationVisibility()
        }
        startStdinReader()
        emit([
            "event": "ready",
            "nativeScreenCaptureAccess": hasNativeScreenAccess(),
        ])
    }

    private func buildPanel() {
        let frame = computeFrame(size: compactSize, corner: lastCorner)
        panel = FloatingPipPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel, .resizable],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.becomesKeyOnlyIfNeeded = true
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = false
        panel.acceptsMouseMovedEvents = true
        panel.minSize = NSSize(width: 96, height: 96)
        panel.maxSize = NSSize(width: 1400, height: 960)
        panel.alphaValue = 0.0

        let container = PipHoverContainerView(frame: NSRect(origin: .zero, size: frame.size))
        container.onHoverChange = { [weak self] inside in
            guard let self = self else { return }
            if inside {
                self.markPointerInsidePanel()
                self.needsFreshCursorCommit = true
                if self.currentCursorKind == "default" {
                    self.currentCursorKind = "grab"
                }
                self.notifyJs("window.__agyPipHover && window.__agyPipHover(true)")
            } else if !self.isUserDragging && !self.isUserResizing && !self.isMenuOpen {
                self.handlePointerExitedPanel()
            }
        }
        container.onMouseMovedInBounds = { [weak self] localPoint in
            self?.applyDesiredCursor(at: localPoint)
        }
        container.onRightClick = { [weak self] event in
            self?.handleRightClick(with: event)
        }
        container.wantsLayer = true
        container.layer?.cornerRadius = 18
        container.layer?.masksToBounds = true
        container.layer?.backgroundColor = NSColor(calibratedRed: 0.047, green: 0.055, blue: 0.078, alpha: 0.98).cgColor
        container.layer?.borderWidth = 1.0
        container.layer?.borderColor = NSColor.white.withAlphaComponent(0.16).cgColor
        container.autoresizingMask = [.width, .height]

        // Bottom hardware GPU video layer (active automatically when ScreenCaptureKit access is granted)
        videoHostView = VideoHostView(frame: container.bounds)
        videoHostView.autoresizingMask = [.width, .height]
        videoHostView.isHidden = true
        container.addSubview(videoHostView)

        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *) {
            let streamer = NativeWindowStreamer(targetLayer: videoLayer)
            streamer.onStateChange = { [weak self] active, fps, cursorComposited in
                guard let self = self else { return }
                self.nativeStreamActive = active
                self.nativeCursorComposited = active && cursorComposited
                if fps > 0 { self.activeNativeFps = fps }
                self.videoHostView.isHidden = !active
                if active {
                    self.videoHostView.needsLayout = true
                    self.videoHostView.layoutSubtreeIfNeeded()
                }
                self.notifyJs("window.__agyPipSync && window.__agyPipSync({ nativeStream: \(active ? "true" : "false"), nativeFps: \(fps), nativeCursorComposited: \(self.nativeCursorComposited ? "true" : "false") })")
                self.emit([
                    "event": "streamMode",
                    "mode": active ? "native-sck" : "cua-jpeg",
                    "fps": fps,
                    "nativeCursorComposited": self.nativeCursorComposited,
                    "nativeScreenCaptureAccess": self.hasNativeScreenAccess(),
                ])
            }
            streamer.onSourceSizeChange = { [weak self] srcSize in
                self?.handleLiveSourceSizeChange(srcSize)
            }
            nativeStreamerAny = streamer
        }
        #endif

        // Top transparent overlay WKWebView for controls, action pill, and fallback JPEG canvas
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "pipHost")
        webView = PipWebView(frame: container.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.navigationDelegate = self
        webView.onRightClick = { [weak self] event in
            self?.handleRightClick(with: event)
        }
        container.addSubview(webView)

        panel.contentView = container

        NotificationCenter.default.addObserver(
            forName: NSWindow.didMoveNotification,
            object: panel,
            queue: .main
        ) { [weak self] _ in
            guard let self = self, self.panel.isVisible, !self.expanded, !self.isProgrammaticMove else { return }
            self.savedCompactOrigin = self.panel.frame.origin
            self.userHasDragged = true
        }
    }

    private func setPinnedOverride(_ next: Bool) {
        if pinnedOverride == next { return }
        pinnedOverride = next
        syncHostActivationVisibility()
        if !pinnedOverride, panel.isVisible, !isUserDragging, !isUserResizing,
           let contentBounds = activeContentBounceBounds(for: panel.frame.size) {
            let clampedOrigin = clampOrigin(panel.frame.origin, size: panel.frame.size, inside: contentBounds, margin: 16.0)
            if hypot(panel.frame.origin.x - clampedOrigin.x, panel.frame.origin.y - clampedOrigin.y) >= 1.0 {
                let targetFrame = clampFrame(NSRect(origin: clampedOrigin, size: panel.frame.size))
                if !expanded && userHasDragged {
                    savedCompactOrigin = targetFrame.origin
                }
                animatePanelFrame(
                    targetFrame,
                    duration: 0.28,
                    timing: CAMediaTimingFunction(controlPoints: 0.22, 1.24, 0.36, 1.0)
                )
            }
        }
        notifyJs("window.__agyPipSync && window.__agyPipSync({ pinned: \(pinnedOverride ? "true" : "false") })")
        emit([
            "event": "pinned",
            "pinned": pinnedOverride,
        ])
    }

    private func computeDesiredStreamEdge(forFrame frameOverride: NSRect? = nil) -> CGFloat {
        let scale = max(1.0, panel?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0)
        let frame = frameOverride ?? panel?.frame ?? NSRect(origin: .zero, size: compactSize)
        let panelLong = max(frame.width, frame.height) * scale
        if expanded {
            return max(1600, min(2400, panelLong))
        }
        return max(960, min(1920, panelLong))
    }

    private func syncNativeStream(targetFrame: NSRect? = nil) {
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            if panel.isVisible, currentWindowId > 0, hasNativeScreenAccess() {
                streamer.start(
                    windowId: currentWindowId,
                    fps: currentFps,
                    autoFps: currentAutoFps,
                    expanded: expanded,
                    includeVirtualCursor: virtualCursorEnabled,
                    maxEdge: computeDesiredStreamEdge(forFrame: targetFrame)
                )
            } else {
                streamer.stop()
            }
        }
        #endif
    }

    private func stopNativeStream() {
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            streamer.stop()
        }
        #endif
    }

    private func setNativePaused(_ paused: Bool) {
        nativePaused = paused
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            streamer.setPaused(paused)
        }
        #endif
    }

    private func applyVideoTransform(zoom: CGFloat, panX: CGFloat, panY: CGFloat) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if zoom <= 1.01 {
            videoLayer.transform = CATransform3DIdentity
        } else {
            var t = CATransform3DIdentity
            t = CATransform3DTranslate(t, panX, -panY, 0)
            t = CATransform3DScale(t, zoom, zoom, 1)
            videoLayer.transform = t
        }
        CATransaction.commit()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webViewLoaded = true
        let isHidden = !logicallyVisible || !panel.isVisible
        notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(nativeCursorComposited ? "true" : "false"), hidden: \(isHidden ? "true" : "false"), paused: \(nativePaused ? "true" : "false"), nativeStream: \(nativeStreamActive ? "true" : "false"), nativeFps: \(activeNativeFps) })")
        if virtualCursorEnabled, !nativeCursorComposited, panel.isVisible, let pending = pendingCursorJson {
            pendingCursorJson = nil
            notifyJs("window.__agyPipCursor && window.__agyPipCursor(\(pending))")
        }
    }

    private func notifyJs(_ js: String) {
        if !currentUrl.isEmpty {
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func encodeJsonLiteral(_ obj: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
              var json = String(data: data, encoding: .utf8) else {
            return nil
        }
        json = json.replacingOccurrences(of: "\u{2028}", with: "\\u2028")
        json = json.replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return json
    }

    private func dispatchMenuActionToJs(_ action: String, payload: [String: Any] = [:]) {
        guard let actionArr = encodeJsonLiteral([action]),
              let payloadJson = encodeJsonLiteral(payload) else { return }
        notifyJs("window.__agyPipMenuAction && window.__agyPipMenuAction((\(actionArr))[0], \(payloadJson))")
    }

    private func formatWindowMenuItemTitle(_ item: [String: Any], vdispTag: String) -> String {
        let title = ((item["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let subtitle = ((item["subtitle"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let inVirtual = (item["inVirtualDisplay"] as? Bool) ?? false
        var base = title.isEmpty ? "Window" : title
        if !subtitle.isEmpty && subtitle != base {
            let clippedSub = subtitle.count > 28 ? String(subtitle.prefix(27)) + "…" : subtitle
            base += " — \(clippedSub)"
        }
        if base.count > 56 {
            base = String(base.prefix(55)) + "…"
        }
        if inVirtual {
            let tag = vdispTag.isEmpty ? "Virtual" : vdispTag
            base += " [\(tag)]"
        }
        return base
    }

    private func populateWindowMenu(
        _ menu: NSMenu,
        items rawItems: [[String: Any]],
        emptyLabel: String,
        vdispTag: String,
        bridge: PipMenuBridge
    ) {
        menu.autoenablesItems = false
        var added = 0
        for item in rawItems {
            guard let pid = (item["pid"] as? NSNumber)?.intValue,
                  let wid = (item["windowId"] as? NSNumber)?.intValue,
                  pid > 0, wid > 0 else {
                continue
            }
            let selected = (item["selected"] as? Bool) ?? false
            let label = formatWindowMenuItemTitle(item, vdispTag: vdispTag)
            let menuItem = bridge.makeItem(
                title: label,
                state: selected ? .on : .off,
                enabled: true
            ) { [weak self] in
                self?.dispatchMenuActionToJs("selectWindow", payload: ["pid": pid, "windowId": wid])
            }
            menu.addItem(menuItem)
            added += 1
        }
        if added == 0 {
            let emptyItem = bridge.makeItem(
                title: emptyLabel.isEmpty ? "No windows available" : emptyLabel,
                state: .off,
                enabled: false
            )
            menu.addItem(emptyItem)
        }
    }

    private func localPointFromAnchorRect(_ rawAnchor: Any?) -> NSPoint? {
        guard let dict = rawAnchor as? [String: Any],
              let bounds = panel?.contentView?.bounds,
              bounds.width > 0, bounds.height > 0,
              let ax = (dict["x"] as? NSNumber)?.doubleValue,
              let ay = (dict["y"] as? NSNumber)?.doubleValue,
              let ah = (dict["height"] as? NSNumber)?.doubleValue else {
            return nil
        }
        let lx = max(4, min(bounds.width - 4, CGFloat(ax)))
        let ly = max(4, min(bounds.height - 4, bounds.height - CGFloat(ay + ah) - 2))
        return NSPoint(x: lx, y: ly)
    }

    private func presentPopupMenu(_ menu: NSMenu, bridge: PipMenuBridge, at preferredLocalPoint: NSPoint? = nil) {
        guard !isMenuOpen, let panel = panel, panel.isVisible, let container = panel.contentView else { return }
        isMenuOpen = true
        stopHoverExitWatchdog()
        cancelPendingJsPointer()
        updateRestingOpacity(animated: false)

        activeMenu = menu
        activeMenuBridge = bridge
        bridge.onDidClose = { [weak self] in
            self?.handleMenuDidClose()
        }
        menu.delegate = bridge

        let localPt: NSPoint
        if let pt = preferredLocalPoint {
            localPt = NSPoint(
                x: max(4, min(container.bounds.width - 4, pt.x)),
                y: max(4, min(container.bounds.height - 4, pt.y))
            )
        } else {
            let mouse = NSEvent.mouseLocation
            localPt = NSPoint(
                x: max(4, min(container.bounds.width - 4, mouse.x - panel.frame.origin.x)),
                y: max(4, min(container.bounds.height - 4, mouse.y - panel.frame.origin.y))
            )
        }

        NSCursor.arrow.set()
        _ = menu.popUp(positioning: nil, at: localPt, in: container)
        endMenuSession()
    }

    private func handleMenuDidClose() {
        guard isMenuOpen else { return }
        isMenuOpen = false
        reconcileHoverAndOpacity()
    }

    private func endMenuSession() {
        let wasOpen = isMenuOpen
        isMenuOpen = false
        if wasOpen {
            reconcileHoverAndOpacity()
        }
        let finishedMenu = activeMenu
        let finishedBridge = activeMenuBridge
        // Release strong menu/bridge refs on next main runloop turn so delayed target-action selectors always complete.
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.isMenuOpen else { return }
            if self.activeMenu === finishedMenu { self.activeMenu = nil }
            if self.activeMenuBridge === finishedBridge { self.activeMenuBridge = nil }
        }
    }

    private func handleRightClick(with event: NSEvent) {
        guard !isMenuOpen, let panel = panel, panel.isVisible else { return }
        let localPt = panel.contentView?.convert(event.locationInWindow, from: nil)
        pendingContextMenuPoint = localPt
        if webViewLoaded && !currentUrl.isEmpty {
            contextMenuRequestEpoch += 1
            let myEpoch = contextMenuRequestEpoch
            webView.evaluateJavaScript("Boolean(window.__agyPipOpenContextMenu && window.__agyPipOpenContextMenu())") { [weak self] result, error in
                DispatchQueue.main.async {
                    guard let self = self, self.contextMenuRequestEpoch == myEpoch, !self.isMenuOpen else { return }
                    let handled = (error == nil) && ((result as? Bool) == true)
                    if !handled {
                        let pt = self.pendingContextMenuPoint
                        self.pendingContextMenuPoint = nil
                        self.showContextMenu(from: self.cachedContextMenuBody ?? [:], at: pt)
                    }
                }
            }
        } else {
            pendingContextMenuPoint = nil
            showContextMenu(from: cachedContextMenuBody ?? [:], at: localPt)
        }
    }

    private func showWindowMenu(from body: [String: Any]) {
        let rawItems = (body["items"] as? [[String: Any]]) ?? []
        let emptyLabel = (body["emptyLabel"] as? String) ?? "No windows available"
        let vdispTag = (body["vdispTag"] as? String) ?? "Virtual"
        let bridge = PipMenuBridge()
        let menu = NSMenu(title: (body["title"] as? String) ?? "Switch Window")
        populateWindowMenu(menu, items: rawItems, emptyLabel: emptyLabel, vdispTag: vdispTag, bridge: bridge)
        let anchorPt = localPointFromAnchorRect(body["anchorRect"])
        presentPopupMenu(menu, bridge: bridge, at: anchorPt)
    }

    private func showContextMenu(from body: [String: Any], at preferredLocalPoint: NSPoint? = nil) {
        let labels = (body["labels"] as? [String: Any]) ?? [:]
        func lbl(_ key: String, _ fallback: String) -> String {
            let v = ((labels[key] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return v.isEmpty ? fallback : v
        }

        let rawItems = (body["items"] as? [[String: Any]]) ?? []
        let emptyLabel = lbl("noWindows", (body["emptyLabel"] as? String) ?? "No windows available")
        let vdispTag = (body["vdispTag"] as? String) ?? "Virtual"
        let selectedDict = body["selected"] as? [String: Any]
        let selPid = (selectedDict?["pid"] as? NSNumber)?.intValue ?? 0
        let selWid = (selectedDict?["windowId"] as? NSNumber)?.intValue ?? 0
        let hasSelected = selPid > 0 && selWid > 0
        let inVirtualDisplay = (body["inVirtualDisplay"] as? Bool) ?? false

        let bridge = PipMenuBridge()
        let menu = NSMenu(title: "PiP")
        menu.autoenablesItems = false

        // 1. Switch Window submenu
        let switchRoot = NSMenuItem(title: lbl("switchWindow", "Switch Window"), action: nil, keyEquivalent: "")
        let switchSubmenu = NSMenu(title: lbl("switchWindow", "Switch Window"))
        populateWindowMenu(switchSubmenu, items: rawItems, emptyLabel: emptyLabel, vdispTag: vdispTag, bridge: bridge)
        switchRoot.submenu = switchSubmenu
        menu.addItem(switchRoot)

        menu.addItem(NSMenuItem.separator())

        // 2. Snap to Corner submenu
        let cornerRoot = NSMenuItem(title: lbl("snapCorner", "Snap to Corner"), action: nil, keyEquivalent: "")
        let cornerSubmenu = NSMenu(title: lbl("snapCorner", "Snap to Corner"))
        cornerSubmenu.autoenablesItems = false
        let cornerSpecs: [(String, String, String)] = [
            ("top-left", "cornerTl", "Top Left"),
            ("top-right", "cornerTr", "Top Right"),
            ("bottom-left", "cornerBl", "Bottom Left"),
            ("bottom-right", "cornerBr", "Bottom Right"),
        ]
        for (cornerKey, labelKey, fallback) in cornerSpecs {
            let isCurrent = !userHasDragged && !expanded && lastCorner == cornerKey
            let cornerItem = bridge.makeItem(
                title: lbl(labelKey, fallback),
                state: isCurrent ? .on : .off,
                enabled: true
            ) { [weak self] in
                self?.snapToCorner(cornerKey)
            }
            cornerSubmenu.addItem(cornerItem)
        }
        cornerRoot.submenu = cornerSubmenu
        menu.addItem(cornerRoot)

        // 3. Reset Position & Size
        let resetItem = bridge.makeItem(
            title: lbl("resetLayout", "Reset Position & Size"),
            state: .off,
            enabled: true
        ) { [weak self] in
            self?.resetLayout()
        }
        menu.addItem(resetItem)

        menu.addItem(NSMenuItem.separator())

        // 4. Move to Main Display / Move to Virtual Display
        let moveTitle = inVirtualDisplay
            ? lbl("moveToMain", "Move to Main Display")
            : lbl("moveToDisplay", "Move to Virtual Display")
        let moveAction = inVirtualDisplay ? "moveToMain" : "moveToDisplay"
        let moveItem = bridge.makeItem(
            title: moveTitle,
            state: .off,
            enabled: hasSelected
        ) { [weak self] in
            self?.dispatchMenuActionToJs(moveAction, payload: ["pid": selPid, "windowId": selWid])
        }
        menu.addItem(moveItem)

        // 5. Resting Ghost Opacity
        let ghostItem = bridge.makeItem(
            title: lbl("ghostMode", "Resting Ghost Opacity"),
            state: ghostMode ? .on : .off,
            enabled: true
        ) { [weak self] in
            guard let self = self else { return }
            self.setGhostMode(!self.ghostMode, syncToJs: true, notifyMenuAction: true)
        }
        menu.addItem(ghostItem)

        menu.addItem(NSMenuItem.separator())

        // 6. Open Settings
        let settingsItem = bridge.makeItem(
            title: lbl("openSettings", "Open Settings"),
            state: .off,
            enabled: true
        ) { [weak self] in
            self?.dispatchMenuActionToJs("openSettings", payload: [:])
        }
        menu.addItem(settingsItem)

        presentPopupMenu(menu, bridge: bridge, at: preferredLocalPoint)
    }

    private static let validCorners = ["top-left", "top-right", "bottom-left", "bottom-right"]

    private func snapToCorner(_ rawCorner: String) {
        let fallbackCorner = Self.validCorners.contains(lastConfiguredCorner) ? lastConfiguredCorner : "top-left"
        let corner = Self.validCorners.contains(rawCorner) ? rawCorner : fallbackCorner
        if expanded {
            expanded = false
            applyVideoTransform(zoom: 1, panX: 0, panY: 0)
            notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false })")
            emit(["event": "expanded", "expanded": false])
        }
        lastCorner = corner
        userHasDragged = false
        savedCompactOrigin = nil
        let targetFrame = computeFrame(size: compactSize, corner: corner, anchorRect: lastAnchorRect)
        animatePanelFrame(
            targetFrame,
            duration: 0.20,
            timing: CAMediaTimingFunction(name: .easeOut)
        ) { [weak self] in
            self?.reconcileHoverAndOpacity()
        }
        syncNativeStream(targetFrame: targetFrame)
        emit(["event": "snapped", "corner": corner])
    }

    private func resetLayout() {
        let corner = Self.validCorners.contains(lastConfiguredCorner) ? lastConfiguredCorner : "top-left"
        if expanded {
            expanded = false
            applyVideoTransform(zoom: 1, panX: 0, panY: 0)
            notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false })")
            emit(["event": "expanded", "expanded": false])
        }
        userHasDragged = false
        userHasResized = false
        savedCompactOrigin = nil
        lastCorner = corner
        if targetAspect > 0.05 {
            let box = presetMaxBounds(for: lastSizePreset, isPortrait: targetAspect < 1.0)
            compactSize = containSize(aspect: targetAspect, maxW: box.width, maxH: box.height, minEdge: 96)
        } else {
            compactSize = presetMaxBounds(for: lastSizePreset, isPortrait: false)
        }
        let targetFrame = computeFrame(size: compactSize, corner: corner, anchorRect: lastAnchorRect)
        animatePanelFrame(
            targetFrame,
            duration: 0.22,
            timing: CAMediaTimingFunction(name: .easeInEaseOut)
        ) { [weak self] in
            self?.reconcileHoverAndOpacity()
        }
        syncNativeStream(targetFrame: targetFrame)
        dispatchMenuActionToJs("resetLayout", payload: ["corner": corner])
        emit(["event": "resetLayout", "corner": corner])
    }

    private func activeScreenFrame() -> NSRect {
        let mouse = NSEvent.mouseLocation
        for screen in NSScreen.screens {
            if NSMouseInRect(mouse, screen.frame, false) {
                return screen.visibleFrame
            }
        }
        return NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    }

    private func screenVisibleFrame(for rect: NSRect) -> NSRect {
        let center = NSPoint(x: rect.midX, y: rect.midY)
        for screen in NSScreen.screens {
            if screen.frame.contains(center) {
                return screen.visibleFrame
            }
        }
        var bestScreen: NSScreen? = nil
        var bestArea: CGFloat = 0
        for screen in NSScreen.screens {
            let inter = rect.intersection(screen.frame)
            if !inter.isNull {
                let area = inter.width * inter.height
                if area > bestArea {
                    bestArea = area
                    bestScreen = screen
                }
            }
        }
        return bestScreen?.visibleFrame ?? activeScreenFrame()
    }

    private func parseAnchorRect(_ raw: Any?) -> NSRect? {
        guard let dict = raw as? [String: Any],
              let ax = (dict["x"] as? NSNumber)?.doubleValue,
              let ay = (dict["y"] as? NSNumber)?.doubleValue,
              let aw = (dict["width"] as? NSNumber)?.doubleValue,
              let ah = (dict["height"] as? NSNumber)?.doubleValue,
              aw >= 260, ah >= 180 else {
            return nil
        }
        // Convert global Quartz top-left coordinates (Chromium/Electron screenX/screenY) to AppKit bottom-left coordinates.
        let primaryHeight = NSScreen.screens.first?.frame.height ?? activeScreenFrame().maxY
        let appKitRect = NSRect(x: ax, y: primaryHeight - (ay + ah), width: aw, height: ah)
        let screenVis = screenVisibleFrame(for: appKitRect)
        let clamped = appKitRect.intersection(screenVis)
        guard !clamped.isNull, clamped.width >= 260, clamped.height >= 180 else {
            return nil
        }
        return clamped
    }

    private func presetMaxBounds(for preset: String, isPortrait: Bool) -> NSSize {
        switch preset {
        case "compact":
            return isPortrait ? NSSize(width: 168, height: 224) : NSSize(width: 224, height: 150)
        case "large":
            return isPortrait ? NSSize(width: 252, height: 336) : NSSize(width: 360, height: 240)
        default:
            return isPortrait ? NSSize(width: 196, height: 264) : NSSize(width: 276, height: 184)
        }
    }

    private func containSize(aspect: CGFloat, maxW: CGFloat, maxH: CGFloat, minEdge: CGFloat = 96) -> NSSize {
        guard aspect > 0.05, aspect.isFinite else {
            return NSSize(width: round(maxW), height: round(maxH))
        }
        var w = maxW
        var h = w / aspect
        if h > maxH {
            h = maxH
            w = h * aspect
        }
        w = max(minEdge, min(maxW, round(w)))
        h = max(minEdge, min(maxH, round(h)))
        return NSSize(width: w, height: h)
    }

    private func handleLiveSourceSizeChange(_ srcSize: CGSize) {
        guard srcSize.width > 40, srcSize.height > 40 else { return }
        let nextAspect = srcSize.width / srcSize.height
        guard nextAspect > 0.05, nextAspect.isFinite else { return }
        let aspectChanged = targetAspect <= 0.05 || abs(nextAspect - targetAspect) > 0.02
        targetAspect = nextAspect
        guard aspectChanged, !expanded, !userHasResized, !isUserResizing, !isUserDragging else { return }
        let box = presetMaxBounds(for: lastSizePreset, isPortrait: nextAspect < 1.0)
        let fitted = containSize(aspect: nextAspect, maxW: box.width, maxH: box.height, minEdge: 96)
        guard abs(fitted.width - compactSize.width) >= 2 || abs(fitted.height - compactSize.height) >= 2 else { return }
        compactSize = fitted
        guard panel.isVisible else { return }
        let targetFrame: NSRect
        if userHasDragged, let orig = savedCompactOrigin {
            targetFrame = clampPanelFrame(NSRect(origin: orig, size: compactSize))
        } else {
            targetFrame = computeFrame(size: compactSize, corner: lastCorner, anchorRect: lastAnchorRect)
        }
        animatePanelFrame(targetFrame, duration: 0.18)
    }

    private func withProgrammaticMove(_ body: () -> Void) {
        programmaticMoveDepth += 1
        body()
        programmaticMoveDepth = max(0, programmaticMoveDepth - 1)
    }

    private func animatePanelFrame(
        _ targetFrame: NSRect,
        duration: TimeInterval,
        timing: CAMediaTimingFunction? = nil,
        completion: (() -> Void)? = nil
    ) {
        programmaticMoveDepth += 1
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = duration
            if let timing = timing {
                ctx.timingFunction = timing
            }
            panel.animator().setFrame(targetFrame, display: true)
        }, completionHandler: { [weak self] in
            if let self = self {
                self.programmaticMoveDepth = max(0, self.programmaticMoveDepth - 1)
            }
            completion?()
        })
    }

    private struct CornerSnapResult {
        let corner: String
        let frame: NSRect
        let matchesDefaultAnchor: Bool
    }

    private func activeContentBounceBounds(for size: NSSize) -> NSRect? {
        guard !pinnedOverride, let anchor = lastAnchorRect else { return nil }
        guard anchor.width >= size.width + 24, anchor.height >= size.height + 24 else { return nil }
        return anchor
    }

    private func clampOrigin(_ origin: NSPoint, size: NSSize, inside bounds: NSRect, margin: CGFloat) -> NSPoint {
        let minX = bounds.minX + margin
        let maxX = bounds.maxX - size.width - margin
        let minY = bounds.minY + margin
        let maxY = bounds.maxY - size.height - margin
        let cx = minX <= maxX ? max(minX, min(maxX, origin.x)) : bounds.midX - size.width / 2
        let cy = minY <= maxY ? max(minY, min(maxY, origin.y)) : bounds.midY - size.height / 2
        return NSPoint(x: round(cx), y: round(cy))
    }

    private func rubberBandAxis(_ value: CGFloat, minVal: CGFloat, maxVal: CGFloat, maxOvershoot: CGFloat = 96.0) -> CGFloat {
        if minVal > maxVal {
            let center = (minVal + maxVal) / 2
            let d = value - center
            let damp = (1.0 - 1.0 / (abs(d) / 140.0 + 1.0)) * maxOvershoot
            return center + (d >= 0 ? damp : -damp)
        }
        if value < minVal {
            let d = minVal - value
            return minVal - (1.0 - 1.0 / (d / 140.0 + 1.0)) * maxOvershoot
        }
        if value > maxVal {
            let d = value - maxVal
            return maxVal + (1.0 - 1.0 / (d / 140.0 + 1.0)) * maxOvershoot
        }
        return value
    }

    private func applyContentRubberBand(origin: NSPoint, size: NSSize, bounds: NSRect, margin: CGFloat = 16.0) -> NSPoint {
        let minX = bounds.minX + margin
        let maxX = bounds.maxX - size.width - margin
        let minY = bounds.minY + margin
        let maxY = bounds.maxY - size.height - margin
        return NSPoint(
            x: round(rubberBandAxis(origin.x, minVal: minX, maxVal: maxX)),
            y: round(rubberBandAxis(origin.y, minVal: minY, maxVal: maxY))
        )
    }

    private func clampPanelFrame(_ rect: NSRect, enforceContentBounds: Bool = true) -> NSRect {
        if enforceContentBounds, let contentBounds = activeContentBounceBounds(for: rect.size) {
            let inBounds = clampOrigin(rect.origin, size: rect.size, inside: contentBounds, margin: 16.0)
            return clampFrame(NSRect(origin: inBounds, size: rect.size))
        }
        return clampFrame(rect)
    }

    private func computeMagneticCornerSnap(
        for currentFrame: NSRect,
        threshold: CGFloat = 44.0,
        restrictToAnchor: Bool = false
    ) -> CornerSnapResult? {
        let corners = ["top-left", "top-right", "bottom-left", "bottom-right"]
        func bestCorner(inAnchor anchorRect: NSRect?, visibleScreen: NSRect?, matchesDefault: Bool) -> CornerSnapResult? {
            var best: CornerSnapResult? = nil
            var bestDist = CGFloat.greatestFiniteMagnitude
            for corner in corners {
                let target = computeFrame(
                    size: currentFrame.size,
                    corner: corner,
                    anchorRect: anchorRect,
                    visibleScreenOverride: visibleScreen
                )
                let dx = abs(currentFrame.origin.x - target.origin.x)
                let dy = abs(currentFrame.origin.y - target.origin.y)
                guard dx <= threshold && dy <= threshold else { continue }
                let dist = hypot(dx, dy)
                if dist < bestDist {
                    bestDist = dist
                    best = CornerSnapResult(corner: corner, frame: target, matchesDefaultAnchor: matchesDefault)
                }
            }
            return best
        }

        if let anchor = lastAnchorRect {
            if let anchorSnap = bestCorner(inAnchor: anchor, visibleScreen: nil, matchesDefault: true) {
                return anchorSnap
            }
            if restrictToAnchor {
                return nil
            }
            let screenVis = screenVisibleFrame(for: currentFrame)
            return bestCorner(inAnchor: nil, visibleScreen: screenVis, matchesDefault: false)
        }
        let screenVis = screenVisibleFrame(for: currentFrame)
        return bestCorner(inAnchor: nil, visibleScreen: screenVis, matchesDefault: true)
    }

    private func computeFrame(
        size: NSSize,
        corner: String,
        anchorRect: NSRect? = nil,
        visibleScreenOverride: NSRect? = nil
    ) -> NSRect {
        let vis = anchorRect ?? visibleScreenOverride ?? activeScreenFrame()
        let margin: CGFloat = anchorRect != nil ? 16 : 18
        let maxW = max(200, vis.width - margin * 2)
        let maxH = max(150, vis.height - margin * 2)
        let w = min(size.width, maxW)
        let h = min(size.height, maxH)
        let x: CGFloat
        let y: CGFloat
        switch corner {
        case "top-left":
            x = vis.minX + margin
            y = vis.maxY - h - margin
        case "bottom-left":
            x = vis.minX + margin
            y = vis.minY + margin
        case "bottom-right":
            x = vis.maxX - w - margin
            y = vis.minY + margin
        default: // top-right
            x = vis.maxX - w - margin
            y = vis.maxY - h - margin
        }
        return NSRect(x: round(x), y: round(y), width: round(w), height: round(h))
    }

    private func clampFrame(_ rect: NSRect) -> NSRect {
        let vis = screenVisibleFrame(for: rect)
        let margin: CGFloat = 12
        let w = min(rect.width, max(200, vis.width - margin * 2))
        let h = min(rect.height, max(150, vis.height - margin * 2))
        let x = max(vis.minX + margin, min(vis.maxX - w - margin, rect.origin.x))
        let y = max(vis.minY + margin, min(vis.maxY - h - margin, rect.origin.y))
        return NSRect(x: round(x), y: round(y), width: round(w), height: round(h))
    }

    private func handleCommand(_ msg: [String: Any]) {
        guard let cmd = msg["cmd"] as? String else { return }
        switch cmd {
        case "show":
            let urlStr = (msg["url"] as? String) ?? ""
            var windowChanged = false
            if let wid = (msg["windowId"] as? NSNumber)?.uint32Value, wid > 0 {
                if currentWindowId > 0 && currentWindowId != wid {
                    windowChanged = true
                }
                currentWindowId = wid
            }
            if windowChanged {
                userHasResized = false
            }
            if let sw = (msg["sourceWidth"] as? NSNumber)?.doubleValue,
               let sh = (msg["sourceHeight"] as? NSNumber)?.doubleValue,
               sw > 40, sh > 40 {
                targetAspect = CGFloat(sw / sh)
            }
            if let autoVal = msg["autoFps"] as? Bool {
                currentAutoFps = autoVal
            }
            if let fpsVal = (msg["fps"] as? NSNumber)?.intValue, fpsVal > 0 {
                currentFps = max(1, min(60, fpsVal))
            }
            if let onlyHost = msg["onlyWhenHostActive"] as? Bool {
                onlyWhenHostActive = onlyHost
            }
            if let vcVal = msg["virtualCursor"] as? Bool {
                virtualCursorEnabled = vcVal
            }
            if let pinVal = msg["pinned"] as? Bool {
                pinnedOverride = pinVal
            }
            if let bid = msg["hostBundleId"] as? String, !bid.isEmpty {
                hostBundleId = bid
            }
            if let corner = msg["corner"] as? String, !corner.isEmpty {
                if corner != lastConfiguredCorner {
                    lastConfiguredCorner = corner
                    lastCorner = corner
                    userHasDragged = false
                    savedCompactOrigin = nil
                }
            }
            if let preset = msg["sizePreset"] as? String, !preset.isEmpty {
                if preset != lastSizePreset {
                    lastSizePreset = preset
                    userHasResized = false
                }
            }
            if msg.keys.contains("anchorRect") {
                lastAnchorRect = parseAnchorRect(msg["anchorRect"])
            }
            if !userHasResized,
               let w = (msg["width"] as? NSNumber)?.doubleValue,
               let h = (msg["height"] as? NSNumber)?.doubleValue,
               w >= 96, h >= 96 {
                compactSize = NSSize(width: w, height: h)
                if targetAspect <= 0.05 {
                    targetAspect = CGFloat(w / h)
                }
            }
            if !urlStr.isEmpty, urlStr != currentUrl, let url = URL(string: urlStr) {
                currentUrl = urlStr
                webViewLoaded = false
                webView.load(URLRequest(url: url))
            }
            let wasLogicallyVisible = logicallyVisible
            logicallyVisible = true
            if !wasLogicallyVisible {
                expanded = false
                applyVideoTransform(zoom: 1, panX: 0, panY: 0)
                setNativePaused(false)
            }
            var pendingCompactFrame: NSRect? = nil
            if !expanded {
                let targetFrame: NSRect
                if userHasDragged, let orig = savedCompactOrigin {
                    targetFrame = clampPanelFrame(NSRect(origin: orig, size: compactSize))
                    savedCompactOrigin = targetFrame.origin
                } else {
                    targetFrame = computeFrame(size: compactSize, corner: lastCorner, anchorRect: lastAnchorRect)
                }
                pendingCompactFrame = targetFrame
                if panel.isVisible {
                    animatePanelFrame(targetFrame, duration: 0.18)
                } else {
                    withProgrammaticMove {
                        panel.setFrame(targetFrame, display: true)
                    }
                }
            }
            let pausedSyncArg = !wasLogicallyVisible ? ", paused: false" : ""
            if isHostAppActive() {
                let targetAlpha = desiredPanelAlpha()
                if !panel.isVisible {
                    panel.alphaValue = 0.0
                    panel.orderFrontRegardless()
                    NSAnimationContext.runAnimationGroup { ctx in
                        ctx.duration = 0.18
                        panel.animator().alphaValue = targetAlpha
                    }
                } else {
                    panel.orderFrontRegardless()
                    if !wasLogicallyVisible || abs(panel.alphaValue - targetAlpha) > 0.02 {
                        NSAnimationContext.runAnimationGroup { ctx in
                            ctx.duration = 0.14
                            panel.animator().alphaValue = targetAlpha
                        }
                    }
                }
                syncNativeStream(targetFrame: pendingCompactFrame)
                notifyJs("window.__agyPipRefresh && window.__agyPipRefresh({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(nativeCursorComposited ? "true" : "false"), hidden: false\(pausedSyncArg), nativeStream: \(nativeStreamActive ? "true" : "false"), nativeFps: \(activeNativeFps) })")
            } else {
                stopNativeStream()
                if panel.isVisible {
                    panel.orderOut(nil)
                }
                notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: false, hidden: true\(pausedSyncArg), nativeStream: false })")
            }
            emit([
                "event": "shown",
                "expanded": expanded,
                "pinned": pinnedOverride,
                "nativeScreenCaptureAccess": hasNativeScreenAccess(),
            ])

        case "config":
            if let onlyHost = msg["onlyWhenHostActive"] as? Bool {
                onlyWhenHostActive = onlyHost
            }
            if let vcVal = msg["virtualCursor"] as? Bool {
                let changed = virtualCursorEnabled != vcVal
                virtualCursorEnabled = vcVal
                if changed {
                    syncNativeStream()
                }
                notifyJs("window.__agyPipSync && window.__agyPipSync({ virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(nativeCursorComposited ? "true" : "false") })")
            }
            if let bid = msg["hostBundleId"] as? String, !bid.isEmpty {
                hostBundleId = bid
            }
            if let pinVal = msg["pinned"] as? Bool {
                pinnedOverride = pinVal
                notifyJs("window.__agyPipSync && window.__agyPipSync({ pinned: \(pinnedOverride ? "true" : "false") })")
            }
            syncHostActivationVisibility()

        case "cursor":
            guard virtualCursorEnabled, !nativeCursorComposited, panel.isVisible else { return }
            if let data = try? JSONSerialization.data(withJSONObject: msg, options: []),
               let json = String(data: data, encoding: .utf8) {
                if !webViewLoaded {
                    pendingCursorJson = json
                    return
                }
                notifyJs("window.__agyPipCursor && window.__agyPipCursor(\(json))")
            }

        case "pin":
            let want = (msg["pinned"] as? Bool) ?? !pinnedOverride
            setPinnedOverride(want)

        case "target":
            if let wid = (msg["windowId"] as? NSNumber)?.uint32Value {
                currentWindowId = wid
            }
            if let autoVal = msg["autoFps"] as? Bool {
                currentAutoFps = autoVal
            }
            if let fpsVal = (msg["fps"] as? NSNumber)?.intValue, fpsVal > 0 {
                currentFps = max(1, min(60, fpsVal))
            }
            syncNativeStream()

        case "hide":
            hidePanel(userInitiated: false)

        case "expand":
            let want = (msg["expanded"] as? Bool) ?? !expanded
            setExpanded(want)

        case "requestScreenCapture":
            let granted = CGRequestScreenCaptureAccess()
            emit([
                "event": "screenAccess",
                "nativeScreenCaptureAccess": granted,
            ])
            if granted {
                syncNativeStream()
            }

        case "quit":
            stopNativeStream()
            NSApp.terminate(nil)

        default:
            break
        }
    }

    private func setExpanded(_ want: Bool) {
        if want == expanded { return }
        expanded = want
        applyVideoTransform(zoom: 1, panX: 0, panY: 0)
        let vis = lastAnchorRect.map { screenVisibleFrame(for: $0) } ?? screenVisibleFrame(for: panel.frame)
        let targetFrame: NSRect
        if expanded {
            if userHasDragged {
                savedCompactOrigin = panel.frame.origin
            }
            let aspect = targetAspect > 0.05 ? targetAspect : (compactSize.width / max(1, compactSize.height))
            let maxW = min(980, vis.width - 72)
            let maxH = min(680, vis.height - 72)
            let fitted = containSize(aspect: aspect, maxW: maxW, maxH: maxH, minEdge: 180)
            let w = fitted.width
            let h = fitted.height
            let centerBox = (lastAnchorRect != nil && lastAnchorRect!.width >= w + 24 && lastAnchorRect!.height >= h + 24)
                ? lastAnchorRect!
                : vis
            let cx = centerBox.midX - w / 2
            let cy = centerBox.midY - h / 2
            targetFrame = clampFrame(NSRect(x: cx, y: cy, width: w, height: h))
        } else {
            if userHasDragged, let orig = savedCompactOrigin {
                targetFrame = clampPanelFrame(NSRect(origin: orig, size: compactSize))
                savedCompactOrigin = targetFrame.origin
            } else {
                targetFrame = computeFrame(size: compactSize, corner: lastCorner, anchorRect: lastAnchorRect)
            }
        }
        animatePanelFrame(
            targetFrame,
            duration: 0.22,
            timing: CAMediaTimingFunction(name: .easeInEaseOut)
        ) { [weak self] in
            self?.reconcileHoverAndOpacity()
        }
        syncNativeStream(targetFrame: targetFrame)
        notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: \(expanded ? "true" : "false") })")
        emit(["event": "expanded", "expanded": expanded])
    }

    private func hidePanel(userInitiated: Bool) {
        logicallyVisible = false
        pendingCursorJson = nil
        if isMenuOpen {
            activeMenu?.cancelTracking()
            isMenuOpen = false
        }
        setNativePaused(false)
        stopNativeStream()
        resetCursorIfOwned()
        if !panel.isVisible {
            expanded = false
            applyVideoTransform(zoom: 1, panX: 0, panY: 0)
            notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false, hidden: true, paused: false, nativeStream: false })")
            emit(["event": userInitiated ? "closed" : "hidden"])
            return
        }
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.14
            panel.animator().alphaValue = 0.0
        }, completionHandler: { [weak self] in
            guard let self = self, !self.logicallyVisible else { return }
            self.panel.orderOut(nil)
            self.expanded = false
            self.applyVideoTransform(zoom: 1, panX: 0, panY: 0)
            self.notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false, hidden: true, paused: false, nativeStream: false })")
            self.emit(["event": userInitiated ? "closed" : "hidden"])
        })
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        switch action {
        case "toggleExpand":
            setExpanded(!expanded)
        case "setExpanded":
            if let v = body["expanded"] as? Bool { setExpanded(v) }
        case "setPinned":
            if let v = body["pinned"] as? Bool { setPinnedOverride(v) }
        case "setPaused":
            if let v = body["paused"] as? Bool { setNativePaused(v) }
        case "setTarget":
            if let wid = (body["windowId"] as? NSNumber)?.uint32Value, wid > 0, wid != currentWindowId {
                currentWindowId = wid
                syncNativeStream()
            }
        case "setHitRegions":
            pointerHitRects = parseHitRects(body["pointer"])
            resizeHitRects = parseHitRects(body["resize"])
            if let localPt = currentLocalMousePoint() {
                markPointerInsidePanel()
                applyDesiredCursor(at: localPt, forceCommit: true)
            }
        case "setCursor":
            if let kind = body["kind"] as? String {
                if let localPt = currentLocalMousePoint() {
                    markPointerInsidePanel()
                    applyDesiredCursor(at: localPt, forceCommit: true)
                } else {
                    currentCursorKind = kind
                    applyDesiredCursor(forceCommit: true)
                }
            }
        case "setTransform":
            let zoom = CGFloat((body["zoom"] as? NSNumber)?.doubleValue ?? 1.0)
            let panX = CGFloat((body["panX"] as? NSNumber)?.doubleValue ?? 0.0)
            let panY = CGFloat((body["panY"] as? NSNumber)?.doubleValue ?? 0.0)
            applyVideoTransform(zoom: zoom, panX: panX, panY: panY)
        case "close":
            hidePanel(userInitiated: true)
        case "showWindowMenu":
            showWindowMenu(from: body)
        case "showContextMenu":
            cachedContextMenuBody = body
            contextMenuRequestEpoch += 1
            let pt = pendingContextMenuPoint
            pendingContextMenuPoint = nil
            showContextMenu(from: body, at: pt)
        case "snapToCorner":
            if let corner = body["corner"] as? String {
                snapToCorner(corner)
            }
        case "resetLayout":
            resetLayout()
        case "setGhostMode":
            if let enabled = body["enabled"] as? Bool {
                setGhostMode(enabled, syncToJs: false, notifyMenuAction: false)
            }
        case "toggleGhostMode":
            let next = (body["enabled"] as? Bool) ?? !ghostMode
            setGhostMode(next, syncToJs: true, notifyMenuAction: false)
        case "dragStart":
            cancelPendingJsPointer()
            isUserDragging = true
            dragMovedEnough = false
            updateRestingOpacity(animated: true)
            // Settle any in-flight spring/snap animator cleanly at the panel's current position before dragging.
            withProgrammaticMove {
                panel.setFrame(panel.frame, display: true)
            }
            dragStartMouse = NSEvent.mouseLocation
            dragStartOrigin = panel.frame.origin
            currentCursorKind = "grabbing"
            applyDesiredCursor(forceCommit: true)
        case "dragMove":
            guard isUserDragging else { return }
            let cur = NSEvent.mouseLocation
            let dx = cur.x - dragStartMouse.x
            let dy = cur.y - dragStartMouse.y
            if !dragMovedEnough && hypot(dx, dy) < 3.0 { return }
            dragMovedEnough = true
            var nextOrigin = NSPoint(x: round(dragStartOrigin.x + dx), y: round(dragStartOrigin.y + dy))
            // Codex-style content-area rubber-band resistance when dragged outside Antigravity's main content pane
            // (skipped when cross-app pinned so users can freely position PiP on another app/monitor).
            if let contentBounds = activeContentBounceBounds(for: panel.frame.size) {
                nextOrigin = applyContentRubberBand(origin: nextOrigin, size: panel.frame.size, bounds: contentBounds, margin: 16.0)
            }
            let clamped = clampFrame(NSRect(origin: nextOrigin, size: panel.frame.size))
            withProgrammaticMove {
                panel.setFrameOrigin(clamped.origin)
            }
        case "dragEnd":
            let wasDragging = isUserDragging
            let didMove = dragMovedEnough
            isUserDragging = false
            dragMovedEnough = false
            let refreshCursorAfterDrag: () -> Void = { [weak self] in
                guard let self = self, !self.isUserDragging, !self.isUserResizing, !self.isMenuOpen else { return }
                if let localPt = self.currentLocalMousePoint() {
                    self.markPointerInsidePanel()
                    self.currentCursorKind = self.resolveCursorKind(at: localPt)
                    self.applyDesiredCursor(at: localPt, forceCommit: true)
                } else {
                    self.handlePointerExitedPanel()
                }
            }
            if wasDragging && didMove {
                let currentFrame = panel.frame
                let springTiming = CAMediaTimingFunction(controlPoints: 0.22, 1.24, 0.36, 1.0)
                if !expanded {
                    if let contentBounds = activeContentBounceBounds(for: currentFrame.size) {
                        let inBoundsOrigin = clampOrigin(currentFrame.origin, size: currentFrame.size, inside: contentBounds, margin: 16.0)
                        let clampedInAnchor = clampFrame(NSRect(origin: inBoundsOrigin, size: currentFrame.size))
                        let pulledOutside = hypot(
                            currentFrame.origin.x - clampedInAnchor.origin.x,
                            currentFrame.origin.y - clampedInAnchor.origin.y
                        ) >= 1.0
                        if let snap = computeMagneticCornerSnap(for: clampedInAnchor, restrictToAnchor: true) {
                            lastCorner = snap.corner
                            userHasDragged = false
                            savedCompactOrigin = nil
                            emit(["event": "snapped", "corner": snap.corner, "bounced": pulledOutside])
                            let dist = hypot(currentFrame.origin.x - snap.frame.origin.x, currentFrame.origin.y - snap.frame.origin.y)
                            if dist >= 1.0 {
                                animatePanelFrame(
                                    snap.frame,
                                    duration: pulledOutside ? 0.28 : 0.16,
                                    timing: pulledOutside ? springTiming : CAMediaTimingFunction(name: .easeOut),
                                    completion: refreshCursorAfterDrag
                                )
                                break
                            } else {
                                withProgrammaticMove { panel.setFrame(snap.frame, display: true) }
                            }
                        } else if pulledOutside {
                            savedCompactOrigin = clampedInAnchor.origin
                            userHasDragged = true
                            emit(["event": "bounced"])
                            animatePanelFrame(
                                clampedInAnchor,
                                duration: 0.28,
                                timing: springTiming,
                                completion: refreshCursorAfterDrag
                            )
                            break
                        } else {
                            savedCompactOrigin = currentFrame.origin
                            userHasDragged = true
                        }
                    } else if let snap = computeMagneticCornerSnap(for: currentFrame) {
                        lastCorner = snap.corner
                        if snap.matchesDefaultAnchor {
                            userHasDragged = false
                            savedCompactOrigin = nil
                        } else {
                            userHasDragged = true
                            savedCompactOrigin = snap.frame.origin
                        }
                        let dist = hypot(
                            currentFrame.origin.x - snap.frame.origin.x,
                            currentFrame.origin.y - snap.frame.origin.y
                        )
                        emit(["event": "snapped", "corner": snap.corner])
                        if dist >= 1.0 {
                            animatePanelFrame(
                                snap.frame,
                                duration: 0.16,
                                timing: CAMediaTimingFunction(name: .easeOut),
                                completion: refreshCursorAfterDrag
                            )
                            break
                        } else {
                            withProgrammaticMove {
                                panel.setFrame(snap.frame, display: true)
                            }
                        }
                    } else {
                        savedCompactOrigin = currentFrame.origin
                        userHasDragged = true
                    }
                } else if let contentBounds = activeContentBounceBounds(for: currentFrame.size) {
                    let inBoundsOrigin = clampOrigin(currentFrame.origin, size: currentFrame.size, inside: contentBounds, margin: 16.0)
                    let clampedInAnchor = clampFrame(NSRect(origin: inBoundsOrigin, size: currentFrame.size))
                    if hypot(currentFrame.origin.x - clampedInAnchor.origin.x, currentFrame.origin.y - clampedInAnchor.origin.y) >= 1.0 {
                        emit(["event": "bounced"])
                        animatePanelFrame(
                            clampedInAnchor,
                            duration: 0.28,
                            timing: springTiming,
                            completion: refreshCursorAfterDrag
                        )
                        break
                    }
                }
            }
            refreshCursorAfterDrag()
        case "resizeStart":
            cancelPendingJsPointer()
            isUserResizing = true
            updateRestingOpacity(animated: true)
            resizeStartMouse = NSEvent.mouseLocation
            resizeStartFrame = panel.frame
            currentCursorKind = "nwse-resize"
            applyDesiredCursor(forceCommit: true)
        case "resizeMove":
            guard isUserResizing else { return }
            let cur = NSEvent.mouseLocation
            let dx = cur.x - resizeStartMouse.x
            let dy = cur.y - resizeStartMouse.y
            let start = resizeStartFrame
            guard start.width > 0, start.height > 0 else { return }
            let vis = screenVisibleFrame(for: start)
            let maxW = max(panel.minSize.width, min(panel.maxSize.width, vis.maxX - start.origin.x - 10))
            let maxH = max(panel.minSize.height, min(panel.maxSize.height, start.maxY - vis.minY - 10))
            let aspect = targetAspect > 0.05 ? targetAspect : (start.width / max(1, start.height))
            let proposedW = max(panel.minSize.width, start.width + dx)
            let proposedH = max(panel.minSize.height, start.height - dy)
            let scaleW = proposedW / start.width
            let scaleH = proposedH / start.height
            let chosenScale = abs(scaleW - 1.0) >= abs(scaleH - 1.0) ? scaleW : scaleH
            var newH = round(start.height * chosenScale)
            var newW = round(newH * aspect)
            if newW > maxW {
                newW = floor(maxW)
                newH = round(newW / aspect)
            }
            if newH > maxH {
                newH = floor(maxH)
                newW = round(newH * aspect)
            }
            if newW < panel.minSize.width {
                newW = panel.minSize.width
                newH = min(maxH, round(newW / aspect))
            }
            if newH < panel.minSize.height {
                newH = panel.minSize.height
                newW = min(maxW, round(newH * aspect))
            }
            let nextFrame = NSRect(x: start.origin.x, y: start.maxY - newH, width: newW, height: newH)
            withProgrammaticMove {
                panel.setFrame(nextFrame, display: true)
            }
        case "resizeEnd":
            if isUserResizing {
                if !expanded {
                    compactSize = panel.frame.size
                    savedCompactOrigin = panel.frame.origin
                    userHasResized = true
                    userHasDragged = true
                }
                syncNativeStream()
            }
            isUserResizing = false
            let mouse = NSEvent.mouseLocation
            if NSPointInRect(mouse, panel.frame) {
                markPointerInsidePanel()
                let localPt = NSPoint(x: mouse.x - panel.frame.origin.x, y: mouse.y - panel.frame.origin.y)
                currentCursorKind = resolveCursorKind(at: localPt)
                applyDesiredCursor(at: localPt, forceCommit: true)
            } else {
                handlePointerExitedPanel()
            }
        case "drag":
            if let event = NSApp.currentEvent {
                panel.performDrag(with: event)
            }
        default:
            break
        }
    }

    private func startStdinReader() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    continue
                }
                DispatchQueue.main.async {
                    self?.handleCommand(obj)
                }
            }
            DispatchQueue.main.async {
                self?.stopNativeStream()
                NSApp.terminate(nil)
            }
        }
    }
}

if CommandLine.arguments.contains("--check-screen-access") {
    let granted = CGPreflightScreenCaptureAccess()
    let line = "{\"nativeScreenCaptureAccess\":\(granted ? "true" : "false")}\n"
    FileHandle.standardOutput.write(Data(line.utf8))
    exit(0)
}

let app = NSApplication.shared
let delegate = PipController()
app.delegate = delegate
app.run()
