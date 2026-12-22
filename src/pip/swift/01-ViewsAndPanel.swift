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

// Enable macOS WindowServer cursor changes for this non-activating .accessory helper process.
// Without `SetsCursorInBackground`, WindowServer silently drops all NSCursor.set() and WKWebView
// CSS cursor changes whenever NSApp.isActive == false (which is always true for a non-activating NSPanel).
// Resolved dynamically via dlopen/dlsym so future macOS SDK changes degrade gracefully without link errors.
func enableBackgroundCursorUpdates() {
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
    var allowKeyInput: Bool = false
    var interceptKeyEquivalents: Bool = false
    var onKeyEquivalent: ((NSEvent) -> Bool)?

    override var canBecomeKey: Bool { allowKeyInput }
    override var canBecomeMain: Bool { false }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard allowKeyInput, event.type == .keyDown else {
            return super.performKeyEquivalent(with: event)
        }
        guard interceptKeyEquivalents else {
            return super.performKeyEquivalent(with: event)
        }
        let mods = event.modifierFlags.intersection([.command, .control, .option, .shift])
        if mods.contains(.command) || mods.contains(.control) {
            if let handler = onKeyEquivalent, handler(event) {
                return true
            }
        }
        return super.performKeyEquivalent(with: event)
    }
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

final class PipMenuActionBox: NSObject {
    let handler: () -> Void
    init(_ handler: @escaping () -> Void) {
        self.handler = handler
    }
}

final class PipMenuBridge: NSObject, NSMenuDelegate {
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

