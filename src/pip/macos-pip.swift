import Cocoa
import WebKit

// Native macOS always-on-top, non-activating Picture-in-Picture NSPanel for AGY Computer Use.
// Communicates via newline-delimited JSON on stdin/stdout and WKScriptMessageHandler "pipHost".

final class FloatingPipPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class PipController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var panel: FloatingPipPanel!
    private var webView: WKWebView!
    private var currentUrl: String = ""
    private var expanded: Bool = false
    private var compactSize: NSSize = NSSize(width: 360, height: 240)
    private var lastCorner: String = "top-left"
    private var lastAnchorRect: NSRect? = nil
    private var savedCompactOrigin: NSPoint? = nil
    private var userHasDragged: Bool = false
    private var isProgrammaticMove: Bool = false

    func emit(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
              var line = String(data: data, encoding: .utf8) else { return }
        line.append("\n")
        FileHandle.standardOutput.write(Data(line.utf8))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildPanel()
        startStdinReader()
        emit(["event": "ready"])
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
        panel.isMovableByWindowBackground = true
        panel.minSize = NSSize(width: 200, height: 150)
        panel.maxSize = NSSize(width: 1400, height: 960)
        panel.alphaValue = 0.0

        let container = NSView(frame: NSRect(origin: .zero, size: frame.size))
        container.wantsLayer = true
        container.layer?.cornerRadius = 18
        container.layer?.masksToBounds = true
        container.layer?.backgroundColor = NSColor(calibratedRed: 0.06, green: 0.07, blue: 0.10, alpha: 0.96).cgColor
        container.layer?.borderWidth = 1.0
        container.layer?.borderColor = NSColor.white.withAlphaComponent(0.16).cgColor
        container.autoresizingMask = [.width, .height]

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "pipHost")
        webView = WKWebView(frame: container.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.navigationDelegate = self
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

    private func notifyJs(_ js: String) {
        if !currentUrl.isEmpty {
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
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

    private func computeFrame(size: NSSize, corner: String, anchorRect: NSRect? = nil) -> NSRect {
        let vis = anchorRect ?? activeScreenFrame()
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
            if let corner = msg["corner"] as? String, !corner.isEmpty {
                if corner != lastCorner {
                    lastCorner = corner
                    userHasDragged = false
                    savedCompactOrigin = nil
                }
            }
            if msg.keys.contains("anchorRect") {
                lastAnchorRect = parseAnchorRect(msg["anchorRect"])
            }
            if let w = msg["width"] as? Double, let h = msg["height"] as? Double, w >= 180, h >= 140 {
                compactSize = NSSize(width: w, height: h)
            }
            if !urlStr.isEmpty, urlStr != currentUrl, let url = URL(string: urlStr) {
                currentUrl = urlStr
                webView.load(URLRequest(url: url))
            }
            if !expanded {
                let targetFrame: NSRect
                if userHasDragged, let orig = savedCompactOrigin {
                    targetFrame = clampFrame(NSRect(origin: orig, size: compactSize))
                } else {
                    targetFrame = computeFrame(size: compactSize, corner: lastCorner, anchorRect: lastAnchorRect)
                }
                if panel.isVisible {
                    isProgrammaticMove = true
                    NSAnimationContext.runAnimationGroup({ ctx in
                        ctx.duration = 0.18
                        panel.animator().setFrame(targetFrame, display: true)
                    }, completionHandler: { [weak self] in
                        self?.isProgrammaticMove = false
                    })
                } else {
                    isProgrammaticMove = true
                    panel.setFrame(targetFrame, display: true)
                    isProgrammaticMove = false
                }
            }
            if !panel.isVisible {
                panel.alphaValue = 0.0
                panel.orderFrontRegardless()
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.18
                    panel.animator().alphaValue = 1.0
                }
            } else {
                panel.orderFrontRegardless()
            }
            notifyJs("window.__agyPipRefresh && window.__agyPipRefresh({ expanded: \(expanded ? "true" : "false") })")
            emit(["event": "shown", "expanded": expanded])

        case "hide":
            hidePanel(userInitiated: false)

        case "expand":
            let want = (msg["expanded"] as? Bool) ?? !expanded
            setExpanded(want)

        case "quit":
            NSApp.terminate(nil)

        default:
            break
        }
    }

    private func setExpanded(_ want: Bool) {
        if want == expanded { return }
        expanded = want
        let vis = lastAnchorRect.map { screenVisibleFrame(for: $0) } ?? screenVisibleFrame(for: panel.frame)
        let targetFrame: NSRect
        if expanded {
            if !userHasDragged {
                savedCompactOrigin = panel.frame.origin
            }
            let aspect = compactSize.width / max(1, compactSize.height)
            let maxW = min(980, vis.width - 72)
            let maxH = min(680, vis.height - 72)
            var w = maxW
            var h = w / max(0.5, min(2.4, aspect))
            if h > maxH {
                h = maxH
                w = h * max(0.5, min(2.4, aspect))
            }
            w = max(560, min(maxW, w))
            h = max(400, min(maxH, h))
            let centerBox = (lastAnchorRect != nil && lastAnchorRect!.width >= w + 24 && lastAnchorRect!.height >= h + 24)
                ? lastAnchorRect!
                : vis
            let cx = centerBox.midX - w / 2
            let cy = centerBox.midY - h / 2
            targetFrame = clampFrame(NSRect(x: cx, y: cy, width: w, height: h))
        } else {
            if let orig = savedCompactOrigin {
                targetFrame = clampFrame(NSRect(origin: orig, size: compactSize))
            } else {
                targetFrame = computeFrame(size: compactSize, corner: lastCorner, anchorRect: lastAnchorRect)
            }
        }
        isProgrammaticMove = true
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.22
            ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            panel.animator().setFrame(targetFrame, display: true)
        }, completionHandler: { [weak self] in
            self?.isProgrammaticMove = false
        })
        emit(["event": "expanded", "expanded": expanded])
    }

    private func hidePanel(userInitiated: Bool) {
        if !panel.isVisible {
            if userInitiated { emit(["event": "closed"]) }
            return
        }
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.14
            panel.animator().alphaValue = 0.0
        }, completionHandler: { [weak self] in
            self?.panel.orderOut(nil)
            self?.expanded = false
            self?.notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: false, hidden: true })")
            self?.emit(["event": userInitiated ? "closed" : "hidden"])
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
        case "close":
            hidePanel(userInitiated: true)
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
                NSApp.terminate(nil)
            }
        }
    }
}

let app = NSApplication.shared
let delegate = PipController()
app.delegate = delegate
app.run()
