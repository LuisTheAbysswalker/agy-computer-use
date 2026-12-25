import Cocoa
import CoreGraphics

extension PipController {
    private static let ghostRestAlpha: CGFloat = 0.55

    func desiredPanelAlpha() -> CGFloat {
        if !ghostMode { return 1.0 }
        if pointerInsidePanel || isUserDragging || isUserResizing || isMenuOpen {
            return 1.0
        }
        return Self.ghostRestAlpha
    }

    func updateRestingOpacity(animated: Bool = true) {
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

    func setGhostMode(_ next: Bool, syncToJs: Bool = true, notifyMenuAction: Bool = false) {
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

    func reconcileHoverAndOpacity() {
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

    func stopHoverExitWatchdog() {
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

    func markPointerInsidePanel() {
        pointerInsidePanel = true
        if !isMenuOpen {
            startHoverExitWatchdog()
        }
        updateRestingOpacity(animated: true)
    }

    func handlePointerExitedPanel() {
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

    func cancelPendingJsPointer() {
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

    func parseHitRects(_ raw: Any?) -> [CGRect] {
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

    func currentLocalMousePoint() -> NSPoint? {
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

    func resolveCursorKind(at localPoint: NSPoint?) -> String {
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

    func applyDesiredCursor(at localPoint: NSPoint? = nil, forceCommit: Bool = false) {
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

    func resetCursorIfOwned() {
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

    private static let validCorners = ["top-left", "top-right", "bottom-left", "bottom-right"]

    func snapToCorner(_ rawCorner: String) {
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

    func resetLayout() {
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

    func screenVisibleFrame(for rect: NSRect) -> NSRect {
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

    func parseAnchorRect(_ raw: Any?) -> NSRect? {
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

    func containSize(aspect: CGFloat, maxW: CGFloat, maxH: CGFloat, minEdge: CGFloat = 96) -> NSSize {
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

    func handleLiveSourceSizeChange(_ srcSize: CGSize) {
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

    func withProgrammaticMove(_ body: () -> Void) {
        programmaticMoveDepth += 1
        body()
        programmaticMoveDepth = max(0, programmaticMoveDepth - 1)
    }

    func animatePanelFrame(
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

    struct CornerSnapResult {
        let corner: String
        let frame: NSRect
        let matchesDefaultAnchor: Bool
    }

    func activeContentBounceBounds(for size: NSSize) -> NSRect? {
        guard !pinnedOverride, let anchor = lastAnchorRect else { return nil }
        guard anchor.width >= size.width + 24, anchor.height >= size.height + 24 else { return nil }
        return anchor
    }

    func clampOrigin(_ origin: NSPoint, size: NSSize, inside bounds: NSRect, margin: CGFloat) -> NSPoint {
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

    func applyContentRubberBand(origin: NSPoint, size: NSSize, bounds: NSRect, margin: CGFloat = 16.0) -> NSPoint {
        let minX = bounds.minX + margin
        let maxX = bounds.maxX - size.width - margin
        let minY = bounds.minY + margin
        let maxY = bounds.maxY - size.height - margin
        return NSPoint(
            x: round(rubberBandAxis(origin.x, minVal: minX, maxVal: maxX)),
            y: round(rubberBandAxis(origin.y, minVal: minY, maxVal: maxY))
        )
    }

    func clampPanelFrame(_ rect: NSRect, enforceContentBounds: Bool = true) -> NSRect {
        if enforceContentBounds, let contentBounds = activeContentBounceBounds(for: rect.size) {
            let inBounds = clampOrigin(rect.origin, size: rect.size, inside: contentBounds, margin: 16.0)
            return clampFrame(NSRect(origin: inBounds, size: rect.size))
        }
        return clampFrame(rect)
    }

    func computeMagneticCornerSnap(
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

    func computeFrame(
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

    func clampFrame(_ rect: NSRect) -> NSRect {
        let vis = screenVisibleFrame(for: rect)
        let margin: CGFloat = 12
        let w = min(rect.width, max(200, vis.width - margin * 2))
        let h = min(rect.height, max(150, vis.height - margin * 2))
        let x = max(vis.minX + margin, min(vis.maxX - w - margin, rect.origin.x))
        let y = max(vis.minY + margin, min(vis.maxY - h - margin, rect.origin.y))
        return NSRect(x: round(x), y: round(y), width: round(w), height: round(h))
    }
}
