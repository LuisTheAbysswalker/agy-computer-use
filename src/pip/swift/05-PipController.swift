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
final class PipController: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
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
    private var pendingAnimatedFrame: NSRect? = nil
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
    #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
    private var videoRecorderAny: AnyObject? = nil
    #endif
    private var isRecordingActive: Bool = false
    private var activeRecordingMinFps: Int? = nil
    private var activeRecordingMinEdge: Int? = nil
    private var sigtermSource: DispatchSourceSignal? = nil
    private var annotationOverlay: AnnotationOverlayController? = nil
    private var coopMonitor: GlobalCoopMonitor? = nil
    private var keyInputReportsInterceptShortcuts: Bool = false

    func emit(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
              var line = String(data: data, encoding: .utf8) else { return }
        line.append("\n")
        try? FileHandle.standardOutput.write(contentsOf: Data(line.utf8))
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
            disableKeyInput()
            // Never tear down SCStream on focus loss while an active recording is running.
            let recordingAlive = isRecorderActive()
            if !recordingAlive {
                stopNativeStream()
            }
            resetCursorIfOwned()
            if panel.isVisible {
                panel.orderOut(nil)
            }
            notifyJs("window.__agyPipSync && window.__agyPipSync({ hidden: true, nativeStream: \(recordingAlive && nativeStreamActive ? "true" : "false") })")
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        installEditMainMenu()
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
        installSignalHandlers()
        setupCoopAndAnnotations()
        emit([
            "event": "ready",
            "nativeScreenCaptureAccess": hasNativeScreenAccess(),
        ])
        coopMonitor?.start()
    }

    private func installEditMainMenu() {
        // Because this helper runs as an `.accessory` app, `NSApp.mainMenu` is `nil` by default.
        // Installing a minimal hidden Edit menu enables standard Cmd+A/C/V/X/Z/Shift+Cmd+Z editing
        // inside WKWebView `<input>`/`<textarea>` elements without showing a menu bar or hijacking activation.
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        appMenuItem.submenu = NSMenu()
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        let editMenu = NSMenu(title: "Edit")

        let undoItem = NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        undoItem.keyEquivalentModifierMask = [.command]
        editMenu.addItem(undoItem)

        let redoItem = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)

        editMenu.addItem(NSMenuItem.separator())

        let cutItem = NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        cutItem.keyEquivalentModifierMask = [.command]
        editMenu.addItem(cutItem)

        let copyItem = NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        copyItem.keyEquivalentModifierMask = [.command]
        editMenu.addItem(copyItem)

        let pasteItem = NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        pasteItem.keyEquivalentModifierMask = [.command]
        editMenu.addItem(pasteItem)

        let selectAllItem = NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        selectAllItem.keyEquivalentModifierMask = [.command]
        editMenu.addItem(selectAllItem)

        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)
        NSApp.mainMenu = mainMenu
    }

    private func setupCoopAndAnnotations() {
        let overlay = AnnotationOverlayController()
        overlay.onCleared = { [weak self] reason in
            self?.emit([
                "event": "annotationsCleared",
                "reason": reason,
            ])
        }
        annotationOverlay = overlay

        let monitor = GlobalCoopMonitor()
        monitor.onDoubleEscPause = { [weak self] ts in
            self?.emit([
                "event": "doubleEscPause",
                "ts": ts,
            ])
        }
        monitor.onHumanMouseOverride = { [weak self] distance, ts in
            self?.emit([
                "event": "humanMouseOverride",
                "distance": distance,
                "ts": ts,
            ])
        }
        monitor.onClearAnnotationsForEsc = { [weak self] in
            self?.annotationOverlay?.clear(reason: "esc")
        }
        monitor.onStatusChange = { [weak self] available in
            self?.emit([
                "event": "globalMonitorStatus",
                "available": available,
            ])
        }
        monitor.shouldIgnoreMouseLocation = { [weak self] loc in
            guard let self = self, let panel = self.panel, panel.isVisible else { return false }
            return panel.frame.insetBy(dx: -8, dy: -8).contains(loc)
        }
        coopMonitor = monitor
    }

    private func cleanupCoopAndAnnotations() {
        coopMonitor?.stop()
        annotationOverlay?.clear(reason: "cmd", emitEvent: false)
    }

    private func installSignalHandlers() {
        signal(SIGTERM, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        source.setEventHandler { [weak self] in
            self?.disableKeyInput(emitIfChanged: false)
            self?.cleanupCoopAndAnnotations()
            self?.stopRecordingSyncIfActive()
            self?.stopNativeStream()
            NSApp.terminate(nil)
        }
        source.resume()
        sigtermSource = source
    }

    func applicationWillTerminate(_ notification: Notification) {
        disableKeyInput(emitIfChanged: false)
        cleanupCoopAndAnnotations()
        stopRecordingSyncIfActive()
        stopNativeStream()
    }

    func windowWillClose(_ notification: Notification) {
        disableKeyInput()
    }

    private static let keyCodeSpecialMap: [UInt16: (key: String, code: String)] = [
        36: ("Enter", "Enter"),
        76: ("Enter", "NumpadEnter"),
        48: ("Tab", "Tab"),
        49: (" ", "Space"),
        51: ("Backspace", "Backspace"),
        53: ("Escape", "Escape"),
        117: ("Delete", "Delete"),
        115: ("Home", "Home"),
        119: ("End", "End"),
        116: ("PageUp", "PageUp"),
        121: ("PageDown", "PageDown"),
        123: ("ArrowLeft", "ArrowLeft"),
        124: ("ArrowRight", "ArrowRight"),
        125: ("ArrowDown", "ArrowDown"),
        126: ("ArrowUp", "ArrowUp"),
        122: ("F1", "F1"),
        120: ("F2", "F2"),
        99: ("F3", "F3"),
        118: ("F4", "F4"),
        96: ("F5", "F5"),
        97: ("F6", "F6"),
        98: ("F7", "F7"),
        100: ("F8", "F8"),
        101: ("F9", "F9"),
        109: ("F10", "F10"),
        103: ("F11", "F11"),
        111: ("F12", "F12"),
    ]

    private static let keyCodeAnsiMap: [UInt16: (key: String, code: String)] = [
        0: ("a", "KeyA"), 11: ("b", "KeyB"), 8: ("c", "KeyC"), 2: ("d", "KeyD"),
        14: ("e", "KeyE"), 3: ("f", "KeyF"), 5: ("g", "KeyG"), 4: ("h", "KeyH"),
        34: ("i", "KeyI"), 38: ("j", "KeyJ"), 40: ("k", "KeyK"), 37: ("l", "KeyL"),
        46: ("m", "KeyM"), 45: ("n", "KeyN"), 31: ("o", "KeyO"), 35: ("p", "KeyP"),
        12: ("q", "KeyQ"), 15: ("r", "KeyR"), 1: ("s", "KeyS"), 17: ("t", "KeyT"),
        32: ("u", "KeyU"), 9: ("v", "KeyV"), 13: ("w", "KeyW"), 7: ("x", "KeyX"),
        16: ("y", "KeyY"), 6: ("z", "KeyZ"),
        29: ("0", "Digit0"), 18: ("1", "Digit1"), 19: ("2", "Digit2"), 20: ("3", "Digit3"),
        21: ("4", "Digit4"), 23: ("5", "Digit5"), 22: ("6", "Digit6"), 26: ("7", "Digit7"),
        28: ("8", "Digit8"), 25: ("9", "Digit9"),
        27: ("-", "Minus"), 24: ("=", "Equal"), 33: ("[", "BracketLeft"), 30: ("]", "BracketRight"),
        42: ("\\", "Backslash"), 41: (";", "Semicolon"), 39: ("'", "Quote"), 50: ("`", "Backquote"),
        43: (",", "Comma"), 47: (".", "Period"), 44: ("/", "Slash"),
    ]

    private func buildKeyEquivalentPayload(for event: NSEvent) -> [String: Any]? {
        guard event.type == .keyDown else { return nil }
        let mods = event.modifierFlags.intersection([.command, .control, .option, .shift])
        guard mods.contains(.command) || mods.contains(.control) else { return nil }

        let keyCode = event.keyCode
        let resolvedKey: String
        let resolvedCode: String

        if let special = Self.keyCodeSpecialMap[keyCode] {
            resolvedKey = special.key
            resolvedCode = special.code
        } else {
            let ansi = Self.keyCodeAnsiMap[keyCode]
            resolvedCode = ansi?.code ?? "KeyCode\(keyCode)"
            let rawChars = event.charactersIgnoringModifiers ?? ""
            let isPrintable = !rawChars.isEmpty && rawChars.unicodeScalars.allSatisfy { scalar in
                scalar.value >= 0x20 && scalar.value != 0x7F && !(scalar.value >= 0xF700 && scalar.value <= 0xF8FF)
            }
            if isPrintable {
                resolvedKey = rawChars
            } else if let fallbackKey = ansi?.key {
                resolvedKey = fallbackKey
            } else {
                return nil
            }
        }

        guard !resolvedKey.isEmpty else { return nil }

        let hasShift = mods.contains(.shift)
        let hasCtrl = mods.contains(.control)
        let hasAlt = mods.contains(.option)
        let hasMeta = mods.contains(.command)
        return [
            "key": resolvedKey,
            "code": resolvedCode,
            "keyCode": Int(keyCode),
            "shift": hasShift,
            "ctrl": hasCtrl,
            "alt": hasAlt,
            "meta": hasMeta,
            "shiftKey": hasShift,
            "ctrlKey": hasCtrl,
            "altKey": hasAlt,
            "metaKey": hasMeta,
        ]
    }

    private func handleKeyEquivalent(_ event: NSEvent) -> Bool {
        guard let panel = panel,
              panel.allowKeyInput,
              panel.interceptKeyEquivalents,
              logicallyVisible,
              panel.isVisible,
              expanded,
              !currentUrl.isEmpty,
              let payload = buildKeyEquivalentPayload(for: event),
              let json = encodeJsonLiteral(payload) else {
            return false
        }
        notifyJs("window.__agyPipKeyEquivalent?.(\(json))")
        return true
    }

    private func emitKeyInputState(enabled: Bool, interceptShortcuts: Bool, includeIntercept: Bool) {
        if includeIntercept {
            emit([
                "event": "keyInput",
                "enabled": enabled,
                "interceptShortcuts": interceptShortcuts,
            ])
        } else {
            emit([
                "event": "keyInput",
                "enabled": enabled,
            ])
        }
    }

    private func setKeyInput(_ wantEnabled: Bool, interceptShortcuts: Bool? = nil, emitState: Bool = false) {
        guard let panel = panel else { return }
        if interceptShortcuts != nil {
            keyInputReportsInterceptShortcuts = true
        }
        let includeIntercept = keyInputReportsInterceptShortcuts || interceptShortcuts != nil
        let wantIntercept = wantEnabled && (interceptShortcuts ?? true)
        if wantEnabled {
            // Fail-closed: only allow key input when PiP is logically visible, on-screen, and expanded.
            guard logicallyVisible, panel.isVisible, expanded else {
                disableKeyInput(emitIfChanged: !emitState)
                if emitState {
                    emitKeyInputState(enabled: false, interceptShortcuts: false, includeIntercept: includeIntercept)
                }
                return
            }
            let wasAllowed = panel.allowKeyInput
            let wasIntercept = panel.interceptKeyEquivalents
            let changed = (!wasAllowed) || (wasIntercept != wantIntercept)
            panel.allowKeyInput = true
            panel.interceptKeyEquivalents = wantIntercept
            if !wasAllowed {
                panel.makeKey()
                if let webView = webView {
                    panel.makeFirstResponder(webView)
                }
            } else if !panel.isKeyWindow {
                panel.makeKey()
            }
            if emitState || changed {
                emitKeyInputState(enabled: true, interceptShortcuts: wantIntercept, includeIntercept: includeIntercept)
            }
        } else {
            disableKeyInput(emitIfChanged: !emitState)
            if emitState {
                emitKeyInputState(enabled: false, interceptShortcuts: false, includeIntercept: includeIntercept)
            }
        }
    }

    @discardableResult
    private func disableKeyInput(emitIfChanged: Bool = true) -> Bool {
        guard let panel = panel else { return false }
        let wasAllowed = panel.allowKeyInput
        let wasIntercept = panel.interceptKeyEquivalents
        let wasKey = panel.isKeyWindow
        panel.allowKeyInput = false
        panel.interceptKeyEquivalents = false
        if wasAllowed || wasIntercept || wasKey {
            if panel.firstResponder !== panel {
                panel.makeFirstResponder(nil)
            }
            panel.resignKey()
        }
        if (wasAllowed || wasIntercept) && emitIfChanged {
            emitKeyInputState(
                enabled: false,
                interceptShortcuts: false,
                includeIntercept: keyInputReportsInterceptShortcuts
            )
        }
        return wasAllowed || wasIntercept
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
        panel.delegate = self
        panel.onKeyEquivalent = { [weak self] event in
            self?.handleKeyEquivalent(event) ?? false
        }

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
            #if canImport(AVFoundation)
            let recorder = WindowVideoRecorder()
            recorder.onStateChange = { [weak self] payload in
                guard let self = self else { return }
                let active = (payload["active"] as? Bool) ?? false
                let wasRecording = self.isRecordingActive
                let hadRecordingOverride = self.activeRecordingMinFps != nil || self.activeRecordingMinEdge != nil
                self.isRecordingActive = active
                if !active {
                    self.activeRecordingMinFps = nil
                    self.activeRecordingMinEdge = nil
                }
                self.emit(payload)
                // When recording finishes/fails, restore normal preview fps & compact edge (or release background stream if hidden).
                if !active && (wasRecording || hadRecordingOverride || !self.logicallyVisible || !self.panel.isVisible) {
                    self.syncNativeStream()
                }
            }
            streamer.onStreamError = { [weak self] reason in
                guard let self = self else { return }
                if let rec = self.videoRecorderAny as? WindowVideoRecorder, rec.isActive {
                    rec.fail(error: reason)
                }
            }
            streamer.videoRecorder = recorder
            videoRecorderAny = recorder
            #endif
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

    private func isRecorderActive() -> Bool {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            return recorder.isActive
        }
        #endif
        return isRecordingActive
    }

    private func finalizeRecordingBeforeTargetSwitch(nextWindowId: CGWindowID) {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder, recorder.isActive {
            let recordedWid = recorder.recordedWindowId
            let effectiveOldWid = recordedWid > 0 ? recordedWid : currentWindowId
            if nextWindowId != effectiveOldWid {
                let res = recorder.stopSync(timeout: 2.5, notifyCallback: false)
                isRecordingActive = false
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                // If stopSync completed within timeout, emit synchronously before switching streams;
                // if it timed out, SyncStopWaitState guarantees late notifyState(ev) emits the final path/bytes.
                if let ev = res.event, !res.alreadyNotified {
                    emit(ev)
                }
            }
        }
        #endif
    }

    private func computeDesiredStreamEdge(forFrame frameOverride: NSRect? = nil) -> CGFloat {
        let scale = max(1.0, panel?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0)
        let frame = frameOverride ?? pendingAnimatedFrame ?? panel?.frame ?? NSRect(origin: .zero, size: compactSize)
        let panelLong = max(frame.width, frame.height) * scale
        if expanded {
            return max(1600, min(2400, panelLong))
        }
        return max(960, min(1920, panelLong))
    }

    private func syncNativeStream(
        targetFrame: NSRect? = nil,
        forceForRecording: Bool = false,
        minFps: Int? = nil,
        minEdge: Int? = nil,
        forceRebuild: Bool = false
    ) {
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            let keepAliveForRecording = forceForRecording || isRecorderActive()
            if (panel.isVisible || keepAliveForRecording), currentWindowId > 0, hasNativeScreenAccess() {
                let recMinFps = minFps ?? (keepAliveForRecording ? activeRecordingMinFps : nil)
                let recMinEdge = minEdge ?? (keepAliveForRecording ? activeRecordingMinEdge : nil)
                let effectiveFps: Int
                let effectiveAutoFps: Bool
                if let reqFps = recMinFps {
                    effectiveFps = max(currentFps, max(1, min(60, reqFps)))
                    effectiveAutoFps = false
                } else {
                    effectiveFps = currentFps
                    effectiveAutoFps = currentAutoFps
                }
                let baseEdge = computeDesiredStreamEdge(forFrame: targetFrame)
                let effectiveEdge = recMinEdge.map { max(baseEdge, CGFloat($0)) } ?? baseEdge
                streamer.start(
                    windowId: currentWindowId,
                    fps: effectiveFps,
                    autoFps: effectiveAutoFps,
                    expanded: expanded,
                    includeVirtualCursor: virtualCursorEnabled,
                    maxEdge: effectiveEdge,
                    forceRebuild: forceRebuild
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

    private func emitRecordingError(_ reason: String, outputPath: String = "") {
        isRecordingActive = false
        emit([
            "event": "recordingState",
            "active": false,
            "outputPath": outputPath,
            "startedAt": Int64(0),
            "durationMs": Int64(0),
            "frameCount": 0,
            "bytes": Int64(0),
            "error": reason,
        ])
    }

    private func startRecordingCommand(outputPath: String, fps: Int, windowId requestedWindowId: CGWindowID = 0, codec: String = "h264") {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *),
           let recorder = videoRecorderAny as? WindowVideoRecorder,
           let streamer = nativeStreamerAny as? NativeWindowStreamer {
            if recorder.isActive {
                recorder.start(outputPath: outputPath, fps: fps, codec: codec)
                return
            }
            guard hasNativeScreenAccess() else {
                emitRecordingError("screen_recording_permission_required", outputPath: outputPath)
                return
            }
            let targetWid = requestedWindowId > 0 ? requestedWindowId : currentWindowId
            guard targetWid > 0 else {
                emitRecordingError("no_target_window", outputPath: outputPath)
                return
            }
            if targetWid != currentWindowId {
                currentWindowId = targetWid
            }
            let safeRecFps = max(1, min(60, fps))
            activeRecordingMinFps = safeRecFps
            activeRecordingMinEdge = 1920
            syncNativeStream(
                targetFrame: pendingAnimatedFrame,
                forceForRecording: true,
                minFps: safeRecFps,
                minEdge: 1920
            )
            // Fail closed: NEVER report active:true if SCStream cannot start.
            guard streamer.isStreamingOrStarting(windowId: targetWid) else {
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                emitRecordingError("stream_not_active", outputPath: outputPath)
                return
            }
            let seedBuffer = streamer.latestCapturedPixelBuffer(for: targetWid)
            recorder.start(outputPath: outputPath, fps: safeRecFps, windowId: targetWid, seedPixelBuffer: seedBuffer, codec: codec)
            return
        }
        #endif
        emitRecordingError("recording_unavailable", outputPath: outputPath)
    }

    private func handleGrabFrameCommand(reqId: String, windowId: CGWindowID, maxDimension: Int, quality: Int) {
        guard !reqId.isEmpty else { return }
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *),
           let streamer = nativeStreamerAny as? NativeWindowStreamer,
           nativeStreamActive,
           windowId > 0 {
            streamer.grabJpegFrame(windowId: windowId, maxDimension: maxDimension, quality: quality) { [weak self] data, width, height in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let jpeg = data, !jpeg.isEmpty, width > 0, height > 0 {
                        self.emit([
                            "event": "frameGrabbed",
                            "reqId": reqId,
                            "ok": true,
                            "windowId": Int(windowId),
                            "width": width,
                            "height": height,
                            "data": jpeg.base64EncodedString(),
                        ])
                    } else {
                        self.emit([
                            "event": "frameGrabbed",
                            "reqId": reqId,
                            "ok": false,
                            "reason": "no_frame",
                        ])
                    }
                }
            }
            return
        }
        #endif
        emit([
            "event": "frameGrabbed",
            "reqId": reqId,
            "ok": false,
            "reason": "stream_inactive",
        ])
    }

    private func stopRecordingCommand(emitIfIdle: Bool = true) {
        let hadOverride = activeRecordingMinFps != nil || activeRecordingMinEdge != nil
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            let wasActive = recorder.isActive
            recorder.stop(emitIfIdle: emitIfIdle)
            if !wasActive && hadOverride {
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                syncNativeStream()
            }
            return
        }
        #endif
        if hadOverride {
            activeRecordingMinFps = nil
            activeRecordingMinEdge = nil
            syncNativeStream()
        }
        if emitIfIdle {
            isRecordingActive = false
            emit([
                "event": "recordingState",
                "active": false,
                "outputPath": "",
                "startedAt": Int64(0),
                "durationMs": Int64(0),
                "frameCount": 0,
                "bytes": Int64(0),
                "error": NSNull(),
            ])
        }
    }

    private func stopRecordingSyncIfActive() {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            let res = recorder.stopSync(timeout: 2.5, notifyCallback: false)
            if let ev = res.event, !res.alreadyNotified {
                emit(ev)
            }
        }
        #endif
        isRecordingActive = false
        activeRecordingMinFps = nil
        activeRecordingMinEdge = nil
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

        // 4b. Start / Stop 60fps MP4 Recording (single source of truth via Sidecar HTTP endpoints)
        let recordingActive = (body["recordingActive"] as? Bool) ?? isRecordingActive
        let recTitle = recordingActive
            ? lbl("stopRecording", "Stop Recording")
            : lbl("startRecording", "Start Recording")
        let recItem = bridge.makeItem(
            title: recTitle,
            state: recordingActive ? .on : .off,
            enabled: recordingActive || hasSelected
        ) { [weak self] in
            self?.dispatchMenuActionToJs("toggleRecording", payload: [:])
        }
        menu.addItem(recItem)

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
            disableKeyInput()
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
            disableKeyInput()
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
        pendingAnimatedFrame = targetFrame
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = duration
            if let timing = timing {
                ctx.timingFunction = timing
            }
            panel.animator().setFrame(targetFrame, display: true)
        }, completionHandler: { [weak self] in
            if let self = self {
                self.programmaticMoveDepth = max(0, self.programmaticMoveDepth - 1)
                if self.programmaticMoveDepth == 0 {
                    self.pendingAnimatedFrame = nil
                }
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
            let prevWindowId = currentWindowId
            let prevUrl = currentUrl
            let prevFps = currentFps
            let prevAutoFps = currentAutoFps
            let prevOnlyWhenHostActive = onlyWhenHostActive
            let prevVirtualCursor = virtualCursorEnabled
            let prevPinned = pinnedOverride
            let prevCorner = lastCorner
            let prevSizePreset = lastSizePreset
            let prevAnchorRect = lastAnchorRect
            let prevCompactSize = compactSize
            let prevTargetAspect = targetAspect
            let wasPanelVisible = panel.isVisible

            let urlStr = (msg["url"] as? String) ?? ""
            var windowChanged = false
            if let wid = (msg["windowId"] as? NSNumber)?.uint32Value, wid > 0 {
                if currentWindowId > 0 && currentWindowId != wid {
                    windowChanged = true
                }
                finalizeRecordingBeforeTargetSwitch(nextWindowId: wid)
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
                disableKeyInput()
                expanded = false
                applyVideoTransform(zoom: 1, panX: 0, panY: 0)
                setNativePaused(false)
            }
            var frameChanged = false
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
                    let sameFrame =
                        abs(panel.frame.origin.x - targetFrame.origin.x) < 0.5 &&
                        abs(panel.frame.origin.y - targetFrame.origin.y) < 0.5 &&
                        abs(panel.frame.width - targetFrame.width) < 0.5 &&
                        abs(panel.frame.height - targetFrame.height) < 0.5
                    if !sameFrame {
                        frameChanged = true
                        animatePanelFrame(targetFrame, duration: 0.18)
                    }
                } else {
                    frameChanged = true
                    withProgrammaticMove {
                        panel.setFrame(targetFrame, display: true)
                    }
                }
            }
            let stateChanged =
                !wasLogicallyVisible ||
                windowChanged ||
                currentWindowId != prevWindowId ||
                currentUrl != prevUrl ||
                currentFps != prevFps ||
                currentAutoFps != prevAutoFps ||
                onlyWhenHostActive != prevOnlyWhenHostActive ||
                virtualCursorEnabled != prevVirtualCursor ||
                pinnedOverride != prevPinned ||
                lastCorner != prevCorner ||
                lastSizePreset != prevSizePreset ||
                lastAnchorRect != prevAnchorRect ||
                abs(compactSize.width - prevCompactSize.width) >= 0.5 ||
                abs(compactSize.height - prevCompactSize.height) >= 0.5 ||
                abs(targetAspect - prevTargetAspect) >= 0.005 ||
                frameChanged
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
                } else if stateChanged {
                    panel.orderFrontRegardless()
                    if !wasLogicallyVisible || abs(panel.alphaValue - targetAlpha) > 0.02 {
                        NSAnimationContext.runAnimationGroup { ctx in
                            ctx.duration = 0.14
                            panel.animator().alphaValue = targetAlpha
                        }
                    }
                }
                syncNativeStream(targetFrame: pendingCompactFrame)
                if stateChanged || !wasPanelVisible {
                    notifyJs("window.__agyPipRefresh && window.__agyPipRefresh({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(nativeCursorComposited ? "true" : "false"), hidden: false\(pausedSyncArg), nativeStream: \(nativeStreamActive ? "true" : "false"), nativeFps: \(activeNativeFps) })")
                }
            } else {
                disableKeyInput()
                let recordingAlive = isRecorderActive()
                if !recordingAlive {
                    stopNativeStream()
                }
                if panel.isVisible {
                    panel.orderOut(nil)
                }
                if stateChanged || wasPanelVisible {
                    notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(recordingAlive && nativeCursorComposited ? "true" : "false"), hidden: true\(pausedSyncArg), nativeStream: \(recordingAlive && nativeStreamActive ? "true" : "false") })")
                }
            }
            if stateChanged || (isHostAppActive() && !wasPanelVisible) {
                emit([
                    "event": "shown",
                    "expanded": expanded,
                    "pinned": pinnedOverride,
                    "nativeScreenCaptureAccess": hasNativeScreenAccess(),
                ])
            }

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
            coopMonitor?.noteSyntheticCursorActivity()
            guard virtualCursorEnabled, !nativeCursorComposited, panel.isVisible else { return }
            if let data = try? JSONSerialization.data(withJSONObject: msg, options: []),
               let json = String(data: data, encoding: .utf8) {
                if !webViewLoaded {
                    pendingCursorJson = json
                    return
                }
                notifyJs("window.__agyPipCursor && window.__agyPipCursor(\(json))")
            }

        case "annotate":
            let reqDisplayId = strictUInt32Value(msg["displayId"])
            let reqDurationMs = strictIntValue(msg["durationMs"])
            annotationOverlay?.show(
                rawAnnotations: msg["annotations"],
                displayId: reqDisplayId,
                durationMs: reqDurationMs
            )

        case "clearAnnotations":
            annotationOverlay?.clear(reason: "cmd")

        case "coopConfig":
            coopMonitor?.updateConfig(
                doubleEscPause: strictBoolValue(msg["doubleEscPause"]),
                humanOverrideOnMouseMove: strictBoolValue(msg["humanOverrideOnMouseMove"]),
                mainDisplayActionActive: strictBoolValue(msg["mainDisplayActionActive"])
            )

        case "pin":
            let want = (msg["pinned"] as? Bool) ?? !pinnedOverride
            setPinnedOverride(want)

        case "target":
            if let wid = (msg["windowId"] as? NSNumber)?.uint32Value {
                finalizeRecordingBeforeTargetSwitch(nextWindowId: wid)
                currentWindowId = wid
            }
            if let autoVal = msg["autoFps"] as? Bool {
                currentAutoFps = autoVal
            }
            if let fpsVal = (msg["fps"] as? NSNumber)?.intValue, fpsVal > 0 {
                currentFps = max(1, min(60, fpsVal))
            }
            syncNativeStream()

        case "refreshStream":
            let reqWid = (msg["windowId"] as? NSNumber)?.uint32Value ?? 0
            if reqWid > 0 && currentWindowId > 0 && reqWid != currentWindowId {
                return
            }
            if reqWid > 0 && currentWindowId == 0 {
                currentWindowId = reqWid
            }
            syncNativeStream(targetFrame: pendingAnimatedFrame, forceRebuild: true)

        case "hide":
            let userDismissed = (msg["userDismissed"] as? Bool) ?? false
            hidePanel(userInitiated: userDismissed)

        case "expand":
            let want = (msg["expanded"] as? Bool) ?? !expanded
            setExpanded(want)

        case "setKeyInput":
            let want = strictBoolValue(msg["enabled"]) ?? false
            let wantIntercept = strictBoolValue(msg["interceptShortcuts"])
            setKeyInput(want, interceptShortcuts: wantIntercept, emitState: true)

        case "requestScreenCapture":
            let granted = CGRequestScreenCaptureAccess()
            emit([
                "event": "screenAccess",
                "nativeScreenCaptureAccess": granted,
            ])
            if granted {
                syncNativeStream()
            }

        case "startRecording":
            let reqWid = (msg["windowId"] as? NSNumber)?.uint32Value ?? 0
            let outPath = (msg["outputPath"] as? String) ?? ""
            let recFps = (msg["fps"] as? NSNumber)?.intValue ?? 60
            let recCodec = (msg["codec"] as? String) ?? "h264"
            startRecordingCommand(outputPath: outPath, fps: recFps, windowId: reqWid, codec: recCodec)

        case "grabFrame":
            let reqId = (msg["reqId"] as? String) ?? ""
            let reqWid = (msg["windowId"] as? NSNumber)?.uint32Value ?? 0
            let maxDim = (msg["maxDimension"] as? NSNumber)?.intValue ?? 960
            let quality = (msg["quality"] as? NSNumber)?.intValue ?? 82
            handleGrabFrameCommand(reqId: reqId, windowId: reqWid, maxDimension: maxDim, quality: quality)

        case "stopRecording":
            let emitIfIdle = (msg["emitIfIdle"] as? Bool) ?? true
            stopRecordingCommand(emitIfIdle: emitIfIdle)

        case "quit":
            disableKeyInput(emitIfChanged: false)
            cleanupCoopAndAnnotations()
            stopRecordingSyncIfActive()
            stopNativeStream()
            NSApp.terminate(nil)

        default:
            break
        }
    }

    private func setExpanded(_ want: Bool) {
        if !want {
            disableKeyInput()
        }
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
        disableKeyInput()
        logicallyVisible = false
        pendingCursorJson = nil
        if isMenuOpen {
            activeMenu?.cancelTracking()
            isMenuOpen = false
        }
        setNativePaused(false)
        // Explicit user close finalizes any active recording; non-interactive hide keeps recording & SCStream alive.
        let keepRecordingAlive = !userInitiated && isRecorderActive()
        if userInitiated {
            stopRecordingCommand(emitIfIdle: false)
        }
        if !keepRecordingAlive {
            stopNativeStream()
        }
        resetCursorIfOwned()
        if !panel.isVisible {
            expanded = false
            applyVideoTransform(zoom: 1, panX: 0, panY: 0)
            notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false, hidden: true, paused: false, nativeStream: \(keepRecordingAlive && nativeStreamActive ? "true" : "false") })")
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
            let streamStillAlive = !userInitiated && self.isRecorderActive() && self.nativeStreamActive
            self.notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false, hidden: true, paused: false, nativeStream: \(streamStillAlive ? "true" : "false") })")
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
        case "setKeyInput":
            let want = strictBoolValue(body["enabled"]) ?? false
            let wantIntercept = strictBoolValue(body["interceptShortcuts"])
            setKeyInput(want, interceptShortcuts: wantIntercept)
        case "setPaused":
            if let v = body["paused"] as? Bool { setNativePaused(v) }
        case "setTarget":
            if let wid = (body["windowId"] as? NSNumber)?.uint32Value, wid > 0, wid != currentWindowId {
                finalizeRecordingBeforeTargetSwitch(nextWindowId: wid)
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
                self?.disableKeyInput(emitIfChanged: false)
                self?.cleanupCoopAndAnnotations()
                self?.stopRecordingSyncIfActive()
                self?.stopNativeStream()
                NSApp.terminate(nil)
            }
        }
    }
}
