import Cocoa
import WebKit
import CoreGraphics
import Darwin
#if canImport(AVFoundation)
import AVFoundation
#endif
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif

final class PipController: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    static let ghostModeDefaultsKey = "agyPipGhostMode"

    var panel: FloatingPipPanel!
    private var videoHostView: VideoHostView!
    var videoLayer: CALayer { videoHostView.videoLayer }
    var webView: PipWebView!
    var webViewLoaded: Bool = false
    var pendingCursorJson: String? = nil
    var currentUrl: String = ""
    var currentWindowId: CGWindowID = 0
    var currentFps: Int = 60
    var activeNativeFps: Int = 60
    var currentAutoFps: Bool = true
    var nativeStreamActive: Bool = false
    var nativeCursorComposited: Bool = false
    var nativePaused: Bool = false
    var logicallyVisible: Bool = false
    private var onlyWhenHostActive: Bool = true
    var virtualCursorEnabled: Bool = true
    var pinnedOverride: Bool = false
    var ghostMode: Bool = false
    var isMenuOpen: Bool = false
    var activeMenu: NSMenu? = nil
    var activeMenuBridge: PipMenuBridge? = nil
    var cachedContextMenuBody: [String: Any]? = nil
    var pendingContextMenuPoint: NSPoint? = nil
    var contextMenuRequestEpoch: Int = 0
    private var hostBundleId: String = "com.google.antigravity"
    var expanded: Bool = false
    var compactSize: NSSize = NSSize(width: 276, height: 184)
    var targetAspect: CGFloat = 0
    var lastSizePreset: String = "medium"
    var lastCorner: String = "top-left"
    var lastConfiguredCorner: String = "top-left"
    var lastAnchorRect: NSRect? = nil
    var savedCompactOrigin: NSPoint? = nil
    var userHasDragged: Bool = false
    var userHasResized: Bool = false
    var programmaticMoveDepth: Int = 0
    var pendingAnimatedFrame: NSRect? = nil
    private var isProgrammaticMove: Bool { programmaticMoveDepth > 0 }
    var isUserDragging: Bool = false
    var dragStartMouse: NSPoint = .zero
    var dragStartOrigin: NSPoint = .zero
    var dragMovedEnough: Bool = false
    var isUserResizing: Bool = false
    var resizeStartMouse: NSPoint = .zero
    var resizeStartFrame: NSRect = .zero
    var currentCursorKind: String = "default"
    var pointerInsidePanel: Bool = false
    var needsFreshCursorCommit: Bool = false
    var pointerHitRects: [CGRect] = []
    var resizeHitRects: [CGRect] = []
    var lastJsPointerSentAt: TimeInterval = 0
    var pendingJsPointerCss: CGPoint? = nil
    var pendingJsPointerWork: DispatchWorkItem? = nil
    var hoverExitWatchdog: Timer? = nil

    #if canImport(ScreenCaptureKit)
    var nativeStreamerAny: AnyObject? = nil
    #endif
    #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
    var videoRecorderAny: AnyObject? = nil
    #endif
    var isRecordingActive: Bool = false
    var activeRecordingMinFps: Int? = nil
    var activeRecordingMinEdge: Int? = nil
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

    func hasNativeScreenAccess() -> Bool {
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

    func setKeyInput(_ wantEnabled: Bool, interceptShortcuts: Bool? = nil, emitState: Bool = false) {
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
    func disableKeyInput(emitIfChanged: Bool = true) -> Bool {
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

    func setPinnedOverride(_ next: Bool) {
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

    func setExpanded(_ want: Bool) {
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

    func hidePanel(userInitiated: Bool) {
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
