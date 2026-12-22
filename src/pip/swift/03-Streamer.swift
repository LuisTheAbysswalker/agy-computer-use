import Cocoa
import WebKit
import CoreGraphics
import CoreImage
import ApplicationServices
import Darwin
#if canImport(AVFoundation)
import AVFoundation
#endif
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import IOSurface
#endif
#if canImport(ScreenCaptureKit)
@available(macOS 12.3, *)
final class NativeWindowStreamer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private weak var targetLayer: CALayer?
    #if canImport(AVFoundation)
    weak var videoRecorder: WindowVideoRecorder?
    #endif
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
    private struct PendingMainFrame {
        let surface: IOSurfaceRef
        let pixelBuffer: CVPixelBuffer
        let epoch: Int
        let fps: Int
        let stream: SCStream
        let contentSize: CGSize?
        let scale: CGFloat?
    }
    private var lastCapturedPixelBuffer: CVPixelBuffer? = nil
    private var lastCapturedWindowId: CGWindowID = 0
    private var pendingMainFrame: PendingMainFrame? = nil
    private var mainCommitScheduled: Bool = false
    private var lastLowPowerCheckAt: TimeInterval = 0
    private var lastResizeReconfigAt: TimeInterval = 0
    private var lastWindowFrameCheckAt: TimeInterval = 0
    private var pendingResizeWork: DispatchWorkItem?
    private var pendingSourceSize: CGSize? = nil
    private var pendingSourceScale: CGFloat? = nil
    private let outputQueue = DispatchQueue(label: "agy.cu.pip.sck", qos: .userInteractive)
    private let windowBoundsQueue = DispatchQueue(label: "agy.cu.pip.bounds", qos: .utility)
    private let grabQueue = DispatchQueue(label: "agy.cu.pip.grab", qos: .userInitiated)
    private static let grabColorSpace: CGColorSpace = CGColorSpaceCreateDeviceRGB()
    private lazy var grabCiContext: CIContext = CIContext(options: [.useSoftwareRenderer: false])
    private var windowBoundsProbeInFlight: Bool = false

    var onStateChange: ((Bool, Int, Bool) -> Void)?
    var onSourceSizeChange: ((CGSize) -> Void)?
    var onStreamError: ((String) -> Void)?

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

    func latestCapturedPixelBuffer(for windowId: CGWindowID) -> CVPixelBuffer? {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard windowId > 0, lastCapturedWindowId == windowId, activeWindowId == windowId else {
            return nil
        }
        return lastCapturedPixelBuffer
    }

    /// Hardware-encode the latest SCStream pixel buffer as a resized JPEG off the capture queue
    /// and release the CVPixelBuffer reference immediately to preserve SCStream's queueDepth=6 pool.
    func grabJpegFrame(
        windowId: CGWindowID,
        maxDimension: Int,
        quality: Int,
        completion: @escaping (Data?, Int, Int) -> Void
    ) {
        guard let pixelBuffer = latestCapturedPixelBuffer(for: windowId) else {
            completion(nil, 0, 0)
            return
        }
        let clampedEdge = max(120, min(2400, maxDimension))
        let clampedQuality = max(20, min(100, quality))
        grabQueue.async { [weak self] in
            guard let self = self else {
                completion(nil, 0, 0)
                return
            }
            let srcW = CVPixelBufferGetWidth(pixelBuffer)
            let srcH = CVPixelBufferGetHeight(pixelBuffer)
            guard srcW >= 16, srcH >= 16 else {
                completion(nil, 0, 0)
                return
            }
            var image = CIImage(cvPixelBuffer: pixelBuffer)
            let maxSrc = max(srcW, srcH)
            var outW = srcW
            var outH = srcH
            if maxSrc > clampedEdge {
                let scale = CGFloat(clampedEdge) / CGFloat(maxSrc)
                image = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
                outW = max(16, Int((CGFloat(srcW) * scale).rounded()))
                outH = max(16, Int((CGFloat(srcH) * scale).rounded()))
            }
            let opts: [CIImageRepresentationOption: Any] = [
                kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: CGFloat(clampedQuality) / 100.0
            ]
            let jpegData = self.grabCiContext.jpegRepresentation(
                of: image,
                colorSpace: Self.grabColorSpace,
                options: opts
            )
            completion(jpegData, outW, outH)
        }
    }

    func isStreamingOrStarting(windowId: CGWindowID) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return windowId > 0 && activeWindowId == windowId && (stream != nil || isStarting)
    }

    private func clearCapturedFrameLocked() {
        lastCapturedPixelBuffer = nil
        lastCapturedWindowId = 0
        pendingMainFrame = nil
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
        cfg.queueDepth = 6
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
        maxEdge desiredEdge: CGFloat? = nil,
        forceRebuild: Bool = false
    ) {
        let clampedFps = autoFps ? computeAutoGear() : max(1, min(60, fps))
        let targetMaxEdge = max(480, min(2400, desiredEdge ?? (expanded ? 1920 : 960)))
        guard windowId > 0, Self.hasPermission() else {
            stop()
            return
        }
        if !forceRebuild, (stream != nil || isStarting), activeWindowId == windowId {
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
                let prevOut = computeOutputSize(
                    sourceSize: sourceWindowSize,
                    scaleFactor: sourceScaleFactor,
                    maxEdge: activeMaxEdge
                )
                let nextOut = computeOutputSize(
                    sourceSize: sourceWindowSize,
                    scaleFactor: sourceScaleFactor,
                    maxEdge: targetMaxEdge
                )
                stateLock.lock()
                activeFps = clampedFps
                autoFpsMode = autoFps
                activeExpanded = expanded
                activeMaxEdge = targetMaxEdge
                if edgeChanged && prevOut != nextOut {
                    clearCapturedFrameLocked()
                }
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
        isStarting = true
        clearCapturedFrameLocked()
        stateLock.unlock()
        lastLowPowerCheckAt = ProcessInfo.processInfo.systemUptime
        lastResizeReconfigAt = 0
        lastWindowFrameCheckAt = 0

        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { [weak self] content, error in
            guard let self = self else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self = self, myEpoch == self.readSnapshot().epoch else { return }
                self.stateLock.lock()
                self.isStarting = false
                self.stateLock.unlock()
                guard error == nil,
                      let shareable = content,
                      let win = shareable.windows.first(where: { $0.windowID == windowId }) else {
                    self.stateLock.lock()
                    self.activeWindowId = 0
                    self.clearCapturedFrameLocked()
                    self.stateLock.unlock()
                    let errReason = error != nil
                        ? "stream_content_failed: \(error!.localizedDescription)"
                        : "target_window_not_found"
                    self.onStreamError?(errReason)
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
                    self.stateLock.lock()
                    self.activeWindowId = 0
                    self.clearCapturedFrameLocked()
                    self.stateLock.unlock()
                    self.compositingNativeCursor = false
                    self.onStreamError?("stream_output_failed: \(error.localizedDescription)")
                    self.onStateChange?(false, 0, false)
                    return
                }

                self.stateLock.lock()
                self.stream = nextStream
                self.stateLock.unlock()
                nextStream.startCapture { [weak self] startErr in
                    guard let self = self else { return }
                    if let startErr = startErr {
                        DispatchQueue.main.async {
                            guard myEpoch == self.readSnapshot().epoch else { return }
                            self.onStreamError?("stream_start_failed: \(startErr.localizedDescription)")
                            self.stopInternal(notifyFallback: true)
                        }
                    }
                }
            }
        }
    }

    func stop() {
        #if canImport(AVFoundation)
        videoRecorder?.stop(emitIfIdle: false)
        #endif
        stopInternal(notifyFallback: true)
    }

    private func stopInternal(notifyFallback: Bool) {
        stateLock.lock()
        streamEpoch += 1
        let wasActive = deliveredFirstFrame
        deliveredFirstFrame = false
        isStarting = false
        let prev = stream
        stream = nil
        activeWindowId = 0
        clearCapturedFrameLocked()
        stateLock.unlock()
        pendingResizeWork?.cancel()
        pendingResizeWork = nil
        pendingSourceSize = nil
        pendingSourceScale = nil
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
        let recordingNow: Bool
        #if canImport(AVFoundation)
        recordingNow = videoRecorder?.isRecording ?? false
        #else
        recordingNow = false
        #endif
        // Allow exactly one hydration frame when resuming a stopped stream while paused (e.g. Cmd+Tab return),
        // and ALWAYS accept frames while recording so pausing preview never starves the active MP4 recorder.
        let allowPreviewVisual = !(snap.paused && snap.deliveredFirstFrame)
        guard type == .screen, (allowPreviewVisual || recordingNow), sampleBuffer.isValid else { return }
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let firstAtt = attachments.first,
              let statusRaw = firstAtt[.status] as? Int,
              let status = SCFrameStatus(rawValue: statusRaw),
              status == .complete else {
            return
        }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }
        let myEpoch = snap.epoch
        stateLock.lock()
        if myEpoch == streamEpoch {
            lastCapturedPixelBuffer = pixelBuffer
            lastCapturedWindowId = activeWindowId
        }
        stateLock.unlock()

        #if canImport(AVFoundation)
        if let recorder = videoRecorder, recorder.isRecording {
            let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
            recorder.append(pixelBuffer: pixelBuffer, presentationTime: pts)
        }
        #endif

        // When preview is paused and already hydrated, skip visual layer updates without starving recording.
        if !allowPreviewVisual {
            return
        }
        guard let surfaceRef = CVPixelBufferGetIOSurface(pixelBuffer)?.takeUnretainedValue() else {
            return
        }

        var liveContentSize: CGSize? = nil
        if let rectDict = firstAtt[.contentRect] as? NSDictionary,
           let rect = CGRect(dictionaryRepresentation: rectDict as CFDictionary),
           rect.width > 16, rect.height > 16 {
            liveContentSize = rect.size
        }
        let liveScale: CGFloat? = (firstAtt[.scaleFactor] as? NSNumber).map { CGFloat($0.doubleValue) }

        let fps = snap.fps
        // Single-slot latest-frame coalescing: replace any un-committed frame under stateLock so
        // blocked main-thread turns (e.g. modal NSMenu) never pile up CVPixelBuffers and starve SCStream's queueDepth=6 pool.
        let nextPending = PendingMainFrame(
            surface: surfaceRef,
            pixelBuffer: pixelBuffer,
            epoch: myEpoch,
            fps: fps,
            stream: stream,
            contentSize: liveContentSize,
            scale: liveScale
        )
        var shouldScheduleMain = false
        stateLock.lock()
        if myEpoch == streamEpoch {
            pendingMainFrame = nextPending
            if !mainCommitScheduled {
                mainCommitScheduled = true
                shouldScheduleMain = true
            }
        }
        stateLock.unlock()

        if !shouldScheduleMain {
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let frameOpt = self.pendingMainFrame
            self.pendingMainFrame = nil
            self.mainCommitScheduled = false
            let liveSnap = (paused: self.paused, deliveredFirstFrame: self.deliveredFirstFrame, epoch: self.streamEpoch, fps: self.activeFps)
            self.stateLock.unlock()

            guard let frame = frameOpt else { return }
            defer { _ = frame.pixelBuffer }
            guard frame.epoch == liveSnap.epoch, self.stream === frame.stream else { return }
            if liveSnap.paused && liveSnap.deliveredFirstFrame { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            self.targetLayer?.contents = frame.surface
            CATransaction.commit()

            let uptime = ProcessInfo.processInfo.systemUptime

            if !liveSnap.deliveredFirstFrame {
                self.stateLock.lock()
                self.deliveredFirstFrame = true
                self.stateLock.unlock()
                self.onStateChange?(true, frame.fps, self.compositingNativeCursor)
                return
            }

            // Track live window movement/resizing off the main thread when compositing display-cropped target + CuaDriver cursor overlay.
            if self.compositingNativeCursor && uptime - self.lastWindowFrameCheckAt >= 0.25 && !self.windowBoundsProbeInFlight {
                self.lastWindowFrameCheckAt = uptime
                self.windowBoundsProbeInFlight = true
                let probeWid = self.activeWindowId
                let probeEpoch = frame.epoch
                let probeStream = frame.stream
                self.windowBoundsQueue.async { [weak self] in
                    guard let self = self else { return }
                    let liveFrameOpt = self.queryCurrentWindowBounds(probeWid)
                    DispatchQueue.main.async { [weak self] in
                        guard let self = self else { return }
                        self.windowBoundsProbeInFlight = false
                        guard probeEpoch == self.readSnapshot().epoch, self.stream === probeStream else { return }
                        guard let liveFrame = liveFrameOpt else { return }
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
                                self.lastResizeReconfigAt = ProcessInfo.processInfo.systemUptime
                                self.reconfigureStreamGeometry(probeStream, epoch: probeEpoch)
                            } else {
                                // Window moved to another display or partially off-screen: rebuild filter cleanly.
                                self.start(
                                    windowId: self.activeWindowId,
                                    fps: self.activeFps,
                                    autoFps: self.autoFpsMode,
                                    expanded: self.activeExpanded,
                                    includeVirtualCursor: self.wantVirtualCursor,
                                    maxEdge: self.activeMaxEdge,
                                    forceRebuild: true
                                )
                            }
                        }
                    }
                }
            }

            // Live target window resize / display scale tracking: keep SCStream output crisp without distortion.
            // Never mutate sourceWindowSize/sourceScaleFactor before passing the throttle gate so continuous drags
            // always reconfigure to the final dimensions once the throttle window elapses.
            if let liveSize = frame.contentSize {
                let diverges = abs(liveSize.width - self.sourceWindowSize.width) > 12 ||
                    abs(liveSize.height - self.sourceWindowSize.height) > 12
                self.pendingSourceSize = diverges ? liveSize : nil
            }
            if let sf = frame.scale, sf >= 0.5 {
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
                self.reconfigureStreamGeometry(frame.stream, epoch: frame.epoch)
            } else if needsReconfig {
                if self.pendingResizeWork == nil {
                    let delay = max(0.05, 0.35 - (uptime - self.lastResizeReconfigAt))
                    let work = DispatchWorkItem { [weak self] in
                        guard let self = self,
                              frame.epoch == self.readSnapshot().epoch,
                              self.stream === frame.stream else { return }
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
                        self.reconfigureStreamGeometry(frame.stream, epoch: frame.epoch)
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
                    self.reconfigureStreamGeometry(frame.stream, epoch: frame.epoch)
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
