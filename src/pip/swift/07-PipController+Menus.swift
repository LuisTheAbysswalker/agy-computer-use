import Cocoa

extension PipController {
    func dispatchMenuActionToJs(_ action: String, payload: [String: Any] = [:]) {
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

    func handleRightClick(with event: NSEvent) {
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

    func showWindowMenu(from body: [String: Any]) {
        let rawItems = (body["items"] as? [[String: Any]]) ?? []
        let emptyLabel = (body["emptyLabel"] as? String) ?? "No windows available"
        let vdispTag = (body["vdispTag"] as? String) ?? "Virtual"
        let bridge = PipMenuBridge()
        let menu = NSMenu(title: (body["title"] as? String) ?? "Switch Window")
        populateWindowMenu(menu, items: rawItems, emptyLabel: emptyLabel, vdispTag: vdispTag, bridge: bridge)
        let anchorPt = localPointFromAnchorRect(body["anchorRect"])
        presentPopupMenu(menu, bridge: bridge, at: anchorPt)
    }

    func showContextMenu(from body: [String: Any], at preferredLocalPoint: NSPoint? = nil) {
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
}
