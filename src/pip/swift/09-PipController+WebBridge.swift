import Cocoa
import WebKit

extension PipController {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webViewLoaded = true
        let isHidden = !logicallyVisible || !panel.isVisible
        notifyJs("window.__agyPipSync && window.__agyPipSync({ expanded: \(expanded ? "true" : "false"), pinned: \(pinnedOverride ? "true" : "false"), ghostMode: \(ghostMode ? "true" : "false"), virtualCursor: \(virtualCursorEnabled ? "true" : "false"), nativeCursorComposited: \(nativeCursorComposited ? "true" : "false"), hidden: \(isHidden ? "true" : "false"), paused: \(nativePaused ? "true" : "false"), nativeStream: \(nativeStreamActive ? "true" : "false"), nativeFps: \(activeNativeFps) })")
        if virtualCursorEnabled, !nativeCursorComposited, panel.isVisible, let pending = pendingCursorJson {
            pendingCursorJson = nil
            notifyJs("window.__agyPipCursor && window.__agyPipCursor(\(pending))")
        }
    }

    func notifyJs(_ js: String) {
        if !currentUrl.isEmpty {
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func encodeJsonLiteral(_ obj: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
              var json = String(data: data, encoding: .utf8) else {
            return nil
        }
        json = json.replacingOccurrences(of: "\u{2028}", with: "\\u2028")
        json = json.replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return json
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
}
