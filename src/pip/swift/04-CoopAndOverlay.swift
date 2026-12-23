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
// MARK: - v0.4.0 Native Click-Through Screen Annotation Overlay & Global Coop Monitor

func strictFiniteDouble(_ raw: Any?) -> Double? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    let val = num.doubleValue
    return val.isFinite ? val : nil
}

func strictIntValue(_ raw: Any?) -> Int? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    let val = num.doubleValue
    guard val.isFinite, val >= Double(Int.min / 2), val <= Double(Int.max / 2) else { return nil }
    return Int(val.rounded())
}

func strictUInt32Value(_ raw: Any?) -> UInt32? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    let val = num.doubleValue
    guard val.isFinite, val >= 0, val <= Double(UInt32.max) else { return nil }
    return UInt32(val)
}

func strictBoolValue(_ raw: Any?) -> Bool? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() else { return nil }
    return num.boolValue
}

private enum AnnotationKind: String {
    case box
    case arrow
    case dot
    case label
}

private struct ParsedAnnotation {
    let kind: AnnotationKind
    let x: CGFloat
    let y: CGFloat
    let width: CGFloat
    let height: CGFloat
    let toX: CGFloat
    let toY: CGFloat
    let label: String?
    let color: NSColor
    let step: Int?
}

private struct LocalAnnotation {
    let kind: AnnotationKind
    let rect: NSRect
    let point: NSPoint
    let toPoint: NSPoint
    let label: String?
    let color: NSColor
    let step: Int?
}

private final class AnnotationOverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class AnnotationOverlayView: NSView {
    private var items: [LocalAnnotation] = []
    private var pulseLayers: [CAShapeLayer] = []

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isOpaque: Bool { false }

    func setAnnotations(_ nextItems: [LocalAnnotation]) {
        clearPulseLayers()
        items = nextItems
        rebuildPulseLayers()
        needsDisplay = true
    }

    func clearAnnotations() {
        clearPulseLayers()
        items = []
        needsDisplay = true
    }

    private func clearPulseLayers() {
        for layerItem in pulseLayers {
            layerItem.removeAllAnimations()
            layerItem.removeFromSuperlayer()
        }
        pulseLayers.removeAll()
    }

    private func rebuildPulseLayers() {
        guard let rootLayer = layer else { return }
        for item in items where item.kind == .dot {
            let r: CGFloat = 8.0
            let circleRect = CGRect(x: -r, y: -r, width: r * 2.0, height: r * 2.0)
            let pulse = CAShapeLayer()
            pulse.contentsScale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
            pulse.bounds = circleRect
            pulse.position = CGPoint(x: item.point.x, y: item.point.y)
            pulse.path = CGPath(ellipseIn: circleRect, transform: nil)
            pulse.fillColor = item.color.withAlphaComponent(0.20).cgColor
            pulse.strokeColor = item.color.withAlphaComponent(0.95).cgColor
            pulse.lineWidth = 2.0

            let scaleAnim = CABasicAnimation(keyPath: "transform.scale")
            scaleAnim.fromValue = 1.0
            scaleAnim.toValue = 2.85

            let fadeAnim = CABasicAnimation(keyPath: "opacity")
            fadeAnim.fromValue = 0.90
            fadeAnim.toValue = 0.0

            let group = CAAnimationGroup()
            group.animations = [scaleAnim, fadeAnim]
            group.duration = 1.35
            group.repeatCount = .infinity
            group.timingFunction = CAMediaTimingFunction(name: .easeOut)
            group.isRemovedOnCompletion = false

            pulse.add(group, forKey: "agyAnnotationPulse")
            rootLayer.addSublayer(pulse)
            pulseLayers.append(pulse)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()
        guard !items.isEmpty else { return }

        for item in items {
            switch item.kind {
            case .box:
                drawBox(item)
            case .arrow:
                drawArrow(item)
            case .dot:
                drawDot(item)
            case .label:
                drawLabelBubble(
                    text: item.label,
                    step: item.step,
                    color: item.color,
                    preferredOrigin: NSPoint(x: item.point.x, y: item.point.y)
                )
            }
        }
    }

    private func drawBox(_ item: LocalAnnotation) {
        let rect = item.rect
        let radius = min(8.0, min(rect.width, rect.height) * 0.25)
        let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)

        item.color.withAlphaComponent(0.14).setFill()
        path.fill()

        NSColor.black.withAlphaComponent(0.45).setStroke()
        path.lineWidth = 5.0
        path.stroke()

        item.color.setStroke()
        path.lineWidth = 2.5
        path.stroke()

        if item.label != nil || item.step != nil {
            drawLabelBubble(
                text: item.label,
                step: item.step,
                color: item.color,
                preferredOrigin: NSPoint(x: rect.minX, y: rect.maxY + 8.0),
                fallbackBelowY: rect.minY - 8.0
            )
        }
    }

    private func drawArrow(_ item: LocalAnnotation) {
        let from = item.point
        let to = item.toPoint
        let dx = to.x - from.x
        let dy = to.y - from.y
        let len = hypot(dx, dy)

        if len > 1.0 {
            let ux = dx / len
            let uy = dy / len
            let px = -uy
            let py = ux
            let headLen = min(16.0, max(10.0, len * 0.28))
            let headHalfW = headLen * 0.48
            let shaftEnd = NSPoint(x: to.x - ux * headLen * 0.72, y: to.y - uy * headLen * 0.72)

            let shaft = NSBezierPath()
            shaft.lineCapStyle = .round
            shaft.move(to: from)
            shaft.line(to: shaftEnd)

            NSColor.black.withAlphaComponent(0.45).setStroke()
            shaft.lineWidth = 5.5
            shaft.stroke()

            item.color.setStroke()
            shaft.lineWidth = 3.0
            shaft.stroke()

            let headBase = NSPoint(x: to.x - ux * headLen, y: to.y - uy * headLen)
            let leftWing = NSPoint(x: headBase.x + px * headHalfW, y: headBase.y + py * headHalfW)
            let rightWing = NSPoint(x: headBase.x - px * headHalfW, y: headBase.y - py * headHalfW)

            let head = NSBezierPath()
            head.move(to: to)
            head.line(to: leftWing)
            head.line(to: rightWing)
            head.close()

            NSColor.black.withAlphaComponent(0.45).setStroke()
            head.lineWidth = 2.5
            head.stroke()

            item.color.setFill()
            head.fill()

            let originDot = NSBezierPath(ovalIn: NSRect(x: from.x - 3.5, y: from.y - 3.5, width: 7.0, height: 7.0))
            item.color.setFill()
            originDot.fill()
        } else {
            let fallbackDot = NSBezierPath(ovalIn: NSRect(x: from.x - 5.0, y: from.y - 5.0, width: 10.0, height: 10.0))
            item.color.setFill()
            fallbackDot.fill()
        }

        if item.label != nil || item.step != nil {
            drawLabelBubble(
                text: item.label,
                step: item.step,
                color: item.color,
                preferredOrigin: NSPoint(x: from.x + 8.0, y: from.y + 10.0)
            )
        }
    }

    private func drawDot(_ item: LocalAnnotation) {
        let pt = item.point
        let outerHalo = NSBezierPath(ovalIn: NSRect(x: pt.x - 9.5, y: pt.y - 9.5, width: 19.0, height: 19.0))
        NSColor.black.withAlphaComponent(0.45).setFill()
        outerHalo.fill()

        let whiteRing = NSBezierPath(ovalIn: NSRect(x: pt.x - 8.0, y: pt.y - 8.0, width: 16.0, height: 16.0))
        NSColor.white.setFill()
        whiteRing.fill()

        let core = NSBezierPath(ovalIn: NSRect(x: pt.x - 6.0, y: pt.y - 6.0, width: 12.0, height: 12.0))
        item.color.setFill()
        core.fill()

        if item.label != nil || item.step != nil {
            drawLabelBubble(
                text: item.label,
                step: item.step,
                color: item.color,
                preferredOrigin: NSPoint(x: pt.x + 14.0, y: pt.y + 10.0)
            )
        }
    }

    private func drawLabelBubble(
        text: String?,
        step: Int?,
        color: NSColor,
        preferredOrigin: NSPoint,
        fallbackBelowY: CGFloat? = nil
    ) {
        let cleanText = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanText.isEmpty || step != nil else { return }

        let font = NSFont.systemFont(ofSize: 13.0, weight: .semibold)
        let para = NSMutableParagraphStyle()
        para.lineBreakMode = .byTruncatingTail
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.white,
            .paragraphStyle: para,
        ]

        let maxTextW = max(80.0, min(340.0, bounds.width - 48.0))
        let textSize: NSSize
        if !cleanText.isEmpty {
            let measured = (cleanText as NSString).boundingRect(
                with: NSSize(width: maxTextW, height: 64.0),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                attributes: attrs
            )
            textSize = NSSize(width: ceil(min(maxTextW, measured.width)), height: ceil(min(44.0, max(16.0, measured.height))))
        } else {
            textSize = .zero
        }

        let badgeDiameter: CGFloat = step != nil ? 20.0 : 0.0
        let gap: CGFloat = (step != nil && !cleanText.isEmpty) ? 7.0 : 0.0
        let padX: CGFloat = 10.0
        let padY: CGFloat = 6.0
        let contentH = max(badgeDiameter, textSize.height)
        let pillW = padX * 2.0 + badgeDiameter + gap + textSize.width
        let pillH = padY * 2.0 + contentH

        let margin: CGFloat = 8.0
        var originY = preferredOrigin.y
        if let belowY = fallbackBelowY, originY + pillH > bounds.maxY - margin {
            originY = belowY - pillH
        }
        let maxX = max(margin, bounds.maxX - pillW - margin)
        let maxY = max(margin, bounds.maxY - pillH - margin)
        let clampedX = max(margin, min(maxX, preferredOrigin.x))
        let clampedY = max(margin, min(maxY, originY))
        let pillRect = NSRect(x: round(clampedX), y: round(clampedY), width: round(pillW), height: round(pillH))

        let pillPath = NSBezierPath(
            roundedRect: pillRect,
            xRadius: min(11.0, pillRect.height / 2.0),
            yRadius: min(11.0, pillRect.height / 2.0)
        )

        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.38)
        shadow.shadowBlurRadius = 10.0
        shadow.shadowOffset = NSSize(width: 0, height: -2.0)
        shadow.set()
        NSColor(srgbRed: 0.075, green: 0.095, blue: 0.145, alpha: 0.92).setFill()
        pillPath.fill()
        NSGraphicsContext.restoreGraphicsState()

        color.withAlphaComponent(0.88).setStroke()
        pillPath.lineWidth = 1.25
        pillPath.stroke()

        var cursorX = pillRect.minX + padX
        if let stepNum = step {
            let badgeRect = NSRect(
                x: cursorX,
                y: pillRect.midY - badgeDiameter / 2.0,
                width: badgeDiameter,
                height: badgeDiameter
            )
            let badgePath = NSBezierPath(ovalIn: badgeRect)
            color.setFill()
            badgePath.fill()

            let stepStr = "\(stepNum)" as NSString
            let stepFont = NSFont.systemFont(ofSize: 11.0, weight: .bold)
            let stepAttrs: [NSAttributedString.Key: Any] = [
                .font: stepFont,
                .foregroundColor: NSColor.white,
            ]
            let stepSize = stepStr.size(withAttributes: stepAttrs)
            let stepOrigin = NSPoint(
                x: badgeRect.midX - stepSize.width / 2.0,
                y: badgeRect.midY - stepSize.height / 2.0
            )
            stepStr.draw(at: stepOrigin, withAttributes: stepAttrs)
            cursorX += badgeDiameter + gap
        }

        if !cleanText.isEmpty {
            let textRect = NSRect(
                x: cursorX,
                y: pillRect.midY - textSize.height / 2.0,
                width: textSize.width,
                height: textSize.height
            )
            (cleanText as NSString).draw(
                with: textRect,
                options: [.usesLineFragmentOrigin, .usesFontLeading, .truncatesLastVisibleLine],
                attributes: attrs
            )
        }
    }
}

final class AnnotationOverlayController {
    static let maxAnnotations = 12
    static let defaultDurationMs = 8000
    static let minDurationMs = 1000
    static let maxDurationMs = 60000

    private var overlayPanel: AnnotationOverlayPanel? = nil
    private var overlayView: AnnotationOverlayView? = nil
    private var dismissWorkItem: DispatchWorkItem? = nil
    private var generation: Int = 0
    private(set) var isVisible: Bool = false

    var onCleared: ((String) -> Void)?

    static func displayId(for screen: NSScreen) -> CGDirectDisplayID? {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
    }

    static func primaryScreenHeight() -> CGFloat {
        let mainId = CGMainDisplayID()
        if let primary = NSScreen.screens.first(where: { displayId(for: $0) == mainId }) {
            return primary.frame.height
        }
        if let first = NSScreen.screens.first {
            return first.frame.height
        }
        let cgMain = CGDisplayBounds(mainId)
        return cgMain.height > 0 ? cgMain.height : 900.0
    }

    static func cgPointToCocoa(_ pt: CGPoint, primaryHeight: CGFloat) -> NSPoint {
        NSPoint(x: pt.x, y: primaryHeight - pt.y)
    }

    static func cgRectToCocoa(_ rect: CGRect, primaryHeight: CGFloat) -> NSRect {
        NSRect(
            x: rect.origin.x,
            y: primaryHeight - (rect.origin.y + rect.height),
            width: rect.width,
            height: rect.height
        )
    }

    static func parseColor(_ raw: String?) -> NSColor {
        let fallback = NSColor(srgbRed: 0.231, green: 0.510, blue: 0.965, alpha: 1.0)
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !trimmed.isEmpty else {
            return fallback
        }
        switch trimmed {
        case "blue":
            return NSColor(srgbRed: 0.231, green: 0.510, blue: 0.965, alpha: 1.0)
        case "cyan", "sky":
            return NSColor(srgbRed: 0.220, green: 0.741, blue: 0.973, alpha: 1.0)
        case "amber", "yellow":
            return NSColor(srgbRed: 0.961, green: 0.620, blue: 0.043, alpha: 1.0)
        case "orange":
            return NSColor(srgbRed: 0.976, green: 0.451, blue: 0.086, alpha: 1.0)
        case "green", "emerald":
            return NSColor(srgbRed: 0.063, green: 0.725, blue: 0.506, alpha: 1.0)
        case "red", "rose":
            return NSColor(srgbRed: 0.937, green: 0.267, blue: 0.267, alpha: 1.0)
        case "purple", "violet", "indigo":
            return NSColor(srgbRed: 0.545, green: 0.361, blue: 0.965, alpha: 1.0)
        case "pink":
            return NSColor(srgbRed: 0.925, green: 0.286, blue: 0.600, alpha: 1.0)
        case "white":
            return NSColor(srgbRed: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        default:
            break
        }
        let hex = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
        guard let value = UInt64(hex, radix: 16) else { return fallback }
        switch hex.count {
        case 3:
            let r = CGFloat(((value >> 8) & 0xF) * 17) / 255.0
            let g = CGFloat(((value >> 4) & 0xF) * 17) / 255.0
            let b = CGFloat((value & 0xF) * 17) / 255.0
            return NSColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
        case 6:
            let r = CGFloat((value >> 16) & 0xFF) / 255.0
            let g = CGFloat((value >> 8) & 0xFF) / 255.0
            let b = CGFloat(value & 0xFF) / 255.0
            return NSColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
        case 8:
            let r = CGFloat((value >> 24) & 0xFF) / 255.0
            let g = CGFloat((value >> 16) & 0xFF) / 255.0
            let b = CGFloat((value >> 8) & 0xFF) / 255.0
            let a = max(0.25, CGFloat(value & 0xFF) / 255.0)
            return NSColor(srgbRed: r, green: g, blue: b, alpha: a)
        default:
            return fallback
        }
    }

    private func parseAnnotations(_ raw: Any?) -> [ParsedAnnotation] {
        guard let arr = raw as? [[String: Any]] else { return [] }
        var parsed: [ParsedAnnotation] = []
        parsed.reserveCapacity(min(arr.count, Self.maxAnnotations))

        for dict in arr {
            if parsed.count >= Self.maxAnnotations { break }
            guard let typeStr = (dict["type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                  let kind = AnnotationKind(rawValue: typeStr),
                  let xVal = strictFiniteDouble(dict["x"]),
                  let yVal = strictFiniteDouble(dict["y"]) else {
                continue
            }

            let rawLabel = (dict["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let label: String?
            if let text = rawLabel, !text.isEmpty {
                label = text.count > 160 ? String(text.prefix(159)) + "…" : text
            } else {
                label = nil
            }
            let stepRaw = strictIntValue(dict["step"])
            let step = (stepRaw != nil && stepRaw! > 0) ? min(999, stepRaw!) : nil
            let color = Self.parseColor(dict["color"] as? String)

            switch kind {
            case .box:
                let wRaw = strictFiniteDouble(dict["width"]) ?? 48.0
                let hRaw = strictFiniteDouble(dict["height"]) ?? 48.0
                let w = max(8.0, min(10000.0, wRaw))
                let h = max(8.0, min(10000.0, hRaw))
                parsed.append(ParsedAnnotation(
                    kind: .box,
                    x: CGFloat(xVal),
                    y: CGFloat(yVal),
                    width: CGFloat(w),
                    height: CGFloat(h),
                    toX: 0,
                    toY: 0,
                    label: label,
                    color: color,
                    step: step
                ))
            case .arrow:
                guard let txVal = strictFiniteDouble(dict["toX"]),
                      let tyVal = strictFiniteDouble(dict["toY"]) else {
                    continue
                }
                parsed.append(ParsedAnnotation(
                    kind: .arrow,
                    x: CGFloat(xVal),
                    y: CGFloat(yVal),
                    width: 0,
                    height: 0,
                    toX: CGFloat(txVal),
                    toY: CGFloat(tyVal),
                    label: label,
                    color: color,
                    step: step
                ))
            case .dot:
                parsed.append(ParsedAnnotation(
                    kind: .dot,
                    x: CGFloat(xVal),
                    y: CGFloat(yVal),
                    width: 0,
                    height: 0,
                    toX: 0,
                    toY: 0,
                    label: label,
                    color: color,
                    step: step
                ))
            case .label:
                guard label != nil || step != nil else { continue }
                parsed.append(ParsedAnnotation(
                    kind: .label,
                    x: CGFloat(xVal),
                    y: CGFloat(yVal),
                    width: 0,
                    height: 0,
                    toX: 0,
                    toY: 0,
                    label: label,
                    color: color,
                    step: step
                ))
            }
        }
        return parsed
    }

    private func resolveTargetScreen(displayId: UInt32?, annotations: [ParsedAnnotation], primaryHeight: CGFloat) -> NSScreen? {
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return nil }
        if let reqId = displayId, reqId > 0,
           let matched = screens.first(where: { Self.displayId(for: $0) == reqId }) {
            return matched
        }
        if let first = annotations.first {
            let probeCG: CGPoint
            switch first.kind {
            case .box:
                probeCG = CGPoint(x: first.x + first.width / 2.0, y: first.y + first.height / 2.0)
            case .arrow:
                probeCG = CGPoint(x: (first.x + first.toX) / 2.0, y: (first.y + first.toY) / 2.0)
            case .dot, .label:
                probeCG = CGPoint(x: first.x, y: first.y)
            }
            let cocoaPt = Self.cgPointToCocoa(probeCG, primaryHeight: primaryHeight)
            if let containing = screens.first(where: { $0.frame.contains(cocoaPt) }) {
                return containing
            }
            if let inclusive = screens.first(where: {
                cocoaPt.x >= $0.frame.minX && cocoaPt.x <= $0.frame.maxX &&
                cocoaPt.y >= $0.frame.minY && cocoaPt.y <= $0.frame.maxY
            }) {
                return inclusive
            }
        }
        return NSScreen.main ?? screens.first
    }

    private func ensureOverlayPanel(frame: NSRect) -> (AnnotationOverlayPanel, AnnotationOverlayView) {
        if let existingPanel = overlayPanel, let existingView = overlayView {
            if existingPanel.frame != frame {
                existingPanel.setFrame(frame, display: false)
                existingView.frame = NSRect(origin: .zero, size: frame.size)
            }
            return (existingPanel, existingView)
        }
        let panel = AnnotationOverlayPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.isReleasedWhenClosed = false
        panel.alphaValue = 0.0

        let view = AnnotationOverlayView(frame: NSRect(origin: .zero, size: frame.size))
        view.autoresizingMask = [.width, .height]
        panel.contentView = view
        overlayPanel = panel
        overlayView = view
        return (panel, view)
    }

    func show(rawAnnotations: Any?, displayId: UInt32?, durationMs rawDurationMs: Int?) {
        let parsed = parseAnnotations(rawAnnotations)
        if parsed.isEmpty {
            if isVisible {
                clear(reason: "cmd")
            }
            return
        }

        let clampedDurationMs: Int
        if let rawDur = rawDurationMs {
            clampedDurationMs = max(Self.minDurationMs, min(Self.maxDurationMs, rawDur))
        } else {
            clampedDurationMs = Self.defaultDurationMs
        }

        let primaryHeight = Self.primaryScreenHeight()
        guard let targetScreen = resolveTargetScreen(
            displayId: displayId,
            annotations: parsed,
            primaryHeight: primaryHeight
        ) else {
            return
        }

        let screenFrame = targetScreen.frame
        let localItems: [LocalAnnotation] = parsed.map { ann in
            let localRect: NSRect
            if ann.kind == .box {
                let cocoaRect = Self.cgRectToCocoa(
                    CGRect(x: ann.x, y: ann.y, width: ann.width, height: ann.height),
                    primaryHeight: primaryHeight
                )
                localRect = NSRect(
                    x: cocoaRect.origin.x - screenFrame.origin.x,
                    y: cocoaRect.origin.y - screenFrame.origin.y,
                    width: cocoaRect.width,
                    height: cocoaRect.height
                )
            } else {
                localRect = .zero
            }
            let cocoaPt = Self.cgPointToCocoa(CGPoint(x: ann.x, y: ann.y), primaryHeight: primaryHeight)
            let localPt = NSPoint(x: cocoaPt.x - screenFrame.origin.x, y: cocoaPt.y - screenFrame.origin.y)
            let cocoaTo = Self.cgPointToCocoa(CGPoint(x: ann.toX, y: ann.toY), primaryHeight: primaryHeight)
            let localTo = NSPoint(x: cocoaTo.x - screenFrame.origin.x, y: cocoaTo.y - screenFrame.origin.y)
            return LocalAnnotation(
                kind: ann.kind,
                rect: localRect,
                point: localPt,
                toPoint: localTo,
                label: ann.label,
                color: ann.color,
                step: ann.step
            )
        }

        dismissWorkItem?.cancel()
        dismissWorkItem = nil
        generation += 1
        let myGen = generation

        let (panel, view) = ensureOverlayPanel(frame: screenFrame)
        view.setAnnotations(localItems)

        let wasVisible = isVisible
        isVisible = true
        if !wasVisible || !panel.isVisible {
            panel.alphaValue = 0.0
            panel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.14
                panel.animator().alphaValue = 1.0
            }
        } else {
            panel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.10
                panel.animator().alphaValue = 1.0
            }
        }

        let delaySec = Double(clampedDurationMs) / 1000.0
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == myGen, self.isVisible, let activePanel = self.overlayPanel else {
                return
            }
            self.dismissWorkItem = nil
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.25
                activePanel.animator().alphaValue = 0.0
            }, completionHandler: { [weak self] in
                DispatchQueue.main.async {
                    guard let self = self, self.generation == myGen, self.isVisible else { return }
                    self.hideOverlayImmediately()
                    self.onCleared?("timeout")
                }
            })
        }
        dismissWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delaySec, execute: work)
    }

    func clear(reason: String, emitEvent: Bool = true) {
        let wasVisible = isVisible
        dismissWorkItem?.cancel()
        dismissWorkItem = nil
        generation += 1
        hideOverlayImmediately()
        if wasVisible && emitEvent {
            onCleared?(reason)
        }
    }

    private func hideOverlayImmediately() {
        isVisible = false
        overlayView?.clearAnnotations()
        if let panel = overlayPanel {
            panel.alphaValue = 0.0
            if panel.isVisible {
                panel.orderOut(nil)
            }
        }
    }
}

final class GlobalCoopMonitor {
    static let escKeyCode: UInt16 = 53
    static let doubleEscWindowSec: TimeInterval = 0.400
    static let syntheticCursorSuppressionSec: TimeInterval = 0.500
    static let humanOverrideThresholdPt: CGFloat = 80.0
    static let humanOverrideWindowSec: TimeInterval = 0.300
    // cua-driver 0.84.1+ stamps every synthetic CGEvent (including NULL-source routes)
    // with big-endian ASCII "CUA_AGNT" in kCGEventSourceUserData.
    static let cuaDriverEventUserData: Int64 = 0x4355_415F_4147_4E54

    private var doubleEscPause: Bool = true
    private var humanOverrideOnMouseMove: Bool = false
    private var mainDisplayActionActive: Bool = false

    private var globalKeyMonitor: Any? = nil
    private var globalMouseMonitor: Any? = nil

    private var lastEscUptime: TimeInterval? = nil
    private var lastSyntheticCursorUptime: TimeInterval = 0
    private var humanOverrideDeltaAccumPt: CGFloat = 0
    private var humanOverrideWindowStartUptime: TimeInterval = 0
    private var lastReportedAvailable: Bool? = nil

    var onDoubleEscPause: ((Int64) -> Void)?
    var onHumanMouseOverride: ((Double, Int64) -> Void)?
    var onClearAnnotationsForEsc: (() -> Void)?
    var onStatusChange: ((Bool) -> Void)?
    var shouldIgnoreMouseLocation: ((NSPoint) -> Bool)?

    private static func nowEpochMs() -> Int64 {
        Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    }

    private static func hasGlobalKeyListenAccess() -> Bool {
        // NSEvent.addGlobalMonitorForEvents(matching: .keyDown) requires macOS Accessibility trust;
        // Input Monitoring alone does not deliver global keyDown events to AppKit monitors.
        AXIsProcessTrusted()
    }

    func start() {
        refreshKeyMonitors(forceEmit: true)
        syncMouseMonitors()
    }

    private func resetHumanOverrideAccum() {
        humanOverrideDeltaAccumPt = 0
        humanOverrideWindowStartUptime = 0
    }

    func stop() {
        removeKeyMonitors()
        removeMouseMonitors()
        mainDisplayActionActive = false
        resetHumanOverrideAccum()
        lastEscUptime = nil
    }

    func updateConfig(
        doubleEscPause nextDoubleEsc: Bool?,
        humanOverrideOnMouseMove nextHumanOverride: Bool?,
        mainDisplayActionActive nextMainActive: Bool?
    ) {
        let wasMonitoringMouse = humanOverrideOnMouseMove && mainDisplayActionActive
        if let v = nextDoubleEsc {
            doubleEscPause = v
        }
        if let v = nextHumanOverride {
            humanOverrideOnMouseMove = v
        }
        if let v = nextMainActive {
            mainDisplayActionActive = v
        }
        let shouldMonitorMouse = humanOverrideOnMouseMove && mainDisplayActionActive
        if !shouldMonitorMouse || !wasMonitoringMouse {
            resetHumanOverrideAccum()
        }
        refreshKeyMonitors(forceEmit: false)
        syncMouseMonitors()
    }

    func noteSyntheticCursorActivity() {
        lastSyntheticCursorUptime = ProcessInfo.processInfo.systemUptime
        resetHumanOverrideAccum()
    }

    private func refreshKeyMonitors(forceEmit: Bool) {
        let trusted = Self.hasGlobalKeyListenAccess()
        if trusted && globalKeyMonitor == nil {
            // Only monitor global keyDown events (other apps); intentionally skip local keyDown so
            // Esc dismissals inside PiP (e.g., exiting takeover or closing NSMenu) cannot falsely
            // count toward doubleEscPause.
            globalKeyMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in
                self?.handleKeyDownEvent(event)
            }
        } else if !trusted && globalKeyMonitor != nil {
            if let mon = globalKeyMonitor {
                NSEvent.removeMonitor(mon)
            }
            globalKeyMonitor = nil
        }
        let available = trusted && (globalKeyMonitor != nil)
        if forceEmit || lastReportedAvailable != available {
            lastReportedAvailable = available
            onStatusChange?(available)
        }
    }

    private func removeKeyMonitors() {
        if let mon = globalKeyMonitor {
            NSEvent.removeMonitor(mon)
            globalKeyMonitor = nil
        }
    }

    private func syncMouseMonitors() {
        let shouldMonitor = humanOverrideOnMouseMove && mainDisplayActionActive
        if shouldMonitor {
            let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
            if globalMouseMonitor == nil {
                // Only monitor global mouse events; never attach a local mouse monitor so moving or hovering
                // inside our own Floating PiP panel never falsely pauses the Agent.
                globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] event in
                    self?.handleMouseMovedEvent(event)
                }
            }
        } else {
            removeMouseMonitors()
        }
    }

    private func removeMouseMonitors() {
        if let mon = globalMouseMonitor {
            NSEvent.removeMonitor(mon)
            globalMouseMonitor = nil
        }
    }

    private static func isCuaDriverTaggedEvent(_ event: NSEvent) -> Bool {
        guard let cg = event.cgEvent else { return false }
        return cg.getIntegerValueField(.eventSourceUserData) == cuaDriverEventUserData
    }

    private static func isSyntheticCursorEvent(_ event: NSEvent) -> Bool {
        guard let cg = event.cgEvent else { return false }
        if cg.getIntegerValueField(.eventSourceUserData) == cuaDriverEventUserData {
            return true
        }
        return cg.getIntegerValueField(.eventSourceUnixProcessID) != 0
    }

    private func handleKeyDownEvent(_ event: NSEvent) {
        // Ignore synthetic Esc keystrokes posted by cua-driver itself ("CUA_AGNT" userData tag),
        // while keeping remote-desktop / software key-remapper Esc presses working for human pause.
        if Self.isCuaDriverTaggedEvent(event) { return }
        guard event.keyCode == Self.escKeyCode else { return }
        guard !event.isARepeat else { return }
        let relevantMods = event.modifierFlags.intersection([.command, .control, .option, .shift])
        guard relevantMods.isEmpty else { return }

        let now = ProcessInfo.processInfo.systemUptime
        let isDoubleEsc: Bool
        if let prev = lastEscUptime, (now - prev) <= Self.doubleEscWindowSec {
            isDoubleEsc = true
            lastEscUptime = nil
        } else {
            isDoubleEsc = false
            lastEscUptime = now
        }

        if isDoubleEsc && doubleEscPause {
            onClearAnnotationsForEsc?()
            onDoubleEscPause?(Self.nowEpochMs())
        } else {
            onClearAnnotationsForEsc?()
        }
    }

    private func handleMouseMovedEvent(_ event: NSEvent) {
        guard humanOverrideOnMouseMove && mainDisplayActionActive else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let currentLoc = NSEvent.mouseLocation
        // Filter software-synthesized CGEventPost pointer moves (both cua-driver 0.84.1+ "CUA_AGNT"
        // userData tags — including NULL-source routes — and non-zero source Unix PIDs), unlike
        // real hardware HID events (userData 0, PID 0).
        if Self.isSyntheticCursorEvent(event) {
            lastSyntheticCursorUptime = now
            resetHumanOverrideAccum()
            return
        }
        if shouldIgnoreMouseLocation?(currentLoc) == true {
            resetHumanOverrideAccum()
            return
        }
        if lastSyntheticCursorUptime > 0 && (now - lastSyntheticCursorUptime) < Self.syntheticCursorSuppressionSec {
            resetHumanOverrideAccum()
            return
        }
        // Accumulate relative HID deltas (event.deltaX / deltaY) within a 300ms burst window instead of
        // absolute screen distance from a baseline point, making override 100% immune to CGWarpMouseCursorPosition
        // teleports across displays.
        let stepDist = hypot(event.deltaX, event.deltaY)
        guard stepDist.isFinite && stepDist > 0 else { return }
        if humanOverrideWindowStartUptime <= 0 || (now - humanOverrideWindowStartUptime) > Self.humanOverrideWindowSec {
            humanOverrideWindowStartUptime = now
            humanOverrideDeltaAccumPt = 0
        }
        humanOverrideDeltaAccumPt += stepDist
        guard humanOverrideDeltaAccumPt >= Self.humanOverrideThresholdPt else { return }

        let totalDist = humanOverrideDeltaAccumPt
        // Disarm immediately so a single physical handoff never double-fires.
        mainDisplayActionActive = false
        resetHumanOverrideAccum()
        removeMouseMonitors()

        let roundedDist = (Double(totalDist) * 100.0).rounded() / 100.0
        onHumanMouseOverride?(roundedDist, Self.nowEpochMs())
    }
}
