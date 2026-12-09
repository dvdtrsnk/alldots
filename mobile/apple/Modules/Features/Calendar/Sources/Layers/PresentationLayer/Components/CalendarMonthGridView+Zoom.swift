#if os(iOS)
import SwiftUI

/// The zoom of the iOS month grid, as `CalendarMonthZoom` describes it. While the fingers move, the weeks on the screen
/// are set to the height they make in each frame, only their places, and the scroll keeps the point under the fingers
/// in place; a day whose arrangement changes moves to it with Core Animation. When the fingers lift, the weeks are set
/// at once to the height they rest at and Core Animation carries every place there from where it was, the scroll
/// with them, along the spring of the system Calendar's settling.
extension CalendarMonthGridView {

    // MARK: - Types
    /// The point that stays where it is on the screen while the weeks change height: in week `week` of `month`,
    /// `fraction` of the week's height below its top. A point in the month's name above its first week stays as far
    /// above that week (`fraction` negative, in points, which do not grow).
    struct PinchAnchor {
        let month: String
        let week: Int
        let fraction: CGFloat
        let startHeight: CGFloat
        /// How far below the top of the screen the point stays when the fingers have not moved together.
        let screenY: CGFloat
    }

    /// A zoom under way: its anchor and how far the fingers moved together.
    struct Zoom {
        var anchor: PinchAnchor?
        var shift: CGFloat = 0
    }

    // MARK: - Methods
    /// The fingers moved, in global coordinates: the weeks take the height they make, the anchor kept in place, moved
    /// as far as the fingers moved together.
    func pinch(_ fingers: CalendarMonthPinch.Fingers) {
        if isMorphing { endMorph() }
        let anchor = zoom.anchor ?? startAnchor(fingersY: fingers.startMiddle)
        zoom.anchor = anchor
        zoom.shift = fingers.middle - fingers.startMiddle
        isScrollEnabled = false
        let height = CalendarMonthZoom.pinched(
            from: anchor?.startHeight ?? rowHeight,
            startDistance: fingers.startDistance,
            distance: fingers.distance
        )
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        rowHeight = height
        relayHeights()
        if let anchor { contentOffset.y = offset(keeping: anchor, rowHeight: height) }
        layOutVisible()
        CATransaction.commit()
    }

    /// The fingers lifted: the weeks rest at the height `CalendarMonthZoom` says, carried there by Core Animation.
    func endPinch() {
        isScrollEnabled = true
        let start = rowHeight
        let end = CalendarMonthZoom.resting(start)
        let endOffset = zoom.anchor.map { offset(keeping: $0, rowHeight: end) } ?? contentOffset.y
        zoom = Zoom()
        // The weeks the settling brings onto the screen are laid out beforehand, where they lie at the start.
        let endTops = tops(at: end)
        let arriving = months.indices.flatMap { index in
            weeks(of: months[index]).indices.compactMap { week -> CGRect? in
                let top = endTops[index] + Self.labelHeight + CGFloat(week) * end
                guard top + end >= endOffset, top <= endOffset + bounds.height else { return nil }
                return rowFrame(WeekKey(month: months[index], week: week))
            }
        }
        if let low = arriving.map(\.minY).min(), let high = arriving.map(\.maxY).max() {
            extraRange = low...high
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layOutVisible()
        isMorphing = true
        var morph = CalendarLayerMorph()
        noteAll(in: &morph)
        rowHeight = end
        relayHeights()
        contentOffset.y = endOffset
        layOutVisible(animatesChanges: false)
        morphGeneration += 1
        let generation = morphGeneration
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, morphGeneration == generation else { return }
            endMorph()
        }
        morph.animate(.settle)
        CATransaction.commit()
        onRowHeight?(end)
    }

    /// Takes every animation off `layer` and the layers under it.
    static func removeAnimations(_ layer: CALayer) {
        layer.removeAllAnimations()
        for sublayer in layer.sublayers ?? [] { removeAnimations(sublayer) }
    }

    // MARK: - Today
    /// Where today's week lies on the screen, in window coordinates, when it is laid out.
    func todayWeekFrame() -> CGRect? {
        let today = content.today
        let month = CalendarDates.firstOfMonth(today)
        guard let index = weeks(of: month).firstIndex(where: { $0.contains(today) }),
              let frame = rowFrame(WeekKey(month: month, week: index)) else { return nil }
        return convert(frame, to: nil)
    }

    /// The offset that shows today's week at the top, under the title, laying the months out around today's first.
    func offsetOfTodayWeek() -> CGFloat? {
        let today = content.today
        let month = CalendarDates.firstOfMonth(today)
        guard let index = weeks(of: month).firstIndex(where: { $0.contains(today) }) else { return nil }
        if let position = months.firstIndex(of: month), position < 4 || position > months.count - 5 {
            lay(around: month)
        } else if !months.contains(month) {
            lay(around: month)
        }
        return offset(toTopOf: month) + CGFloat(index) * rowHeight
    }
}

// MARK: - Private
private extension CalendarMonthGridView {

    /// The point of the month that lies `CalendarMonthZoom.anchorLift(startHeight:)` above the middle of the fingers
    /// on the screen; nil when no month holds it.
    func startAnchor(fingersY: CGFloat) -> PinchAnchor? {
        guard bounds.height > 0 else { return nil }
        let lift = CalendarMonthZoom.anchorLift(startHeight: rowHeight)
        let local = convert(CGPoint(x: 0, y: fingersY), from: nil).y - contentOffset.y
        let point = min(max(local - lift, 0), bounds.height)
        let held = contentOffset.y + point
        guard let index = tops.lastIndex(where: { $0 <= held }) else { return nil }
        let month = months[index]
        let inMonth = held - tops[index] - Self.labelHeight
        let count = weeks(of: month).count
        let week = inMonth < 0 ? 0 : min(Int(inMonth / rowHeight), count - 1)
        return PinchAnchor(
            month: month,
            week: week,
            fraction: inMonth < 0 ? inMonth : (inMonth - CGFloat(week) * rowHeight) / rowHeight,
            startHeight: rowHeight,
            screenY: point
        )
    }

    /// The offset that keeps the anchor, with weeks `rowHeight` tall, where it lay when the zoom began, moved as far
    /// as the fingers moved together.
    func offset(keeping anchor: PinchAnchor, rowHeight: CGFloat) -> CGFloat {
        guard let index = months.firstIndex(of: anchor.month) else { return contentOffset.y }
        let top = tops(at: rowHeight)[index] + Self.labelHeight
        let inMonth = anchor.fraction < 0
            ? anchor.fraction
            : (CGFloat(anchor.week) + anchor.fraction) * rowHeight
        return top + inMonth - anchor.screenY - zoom.shift
    }

    /// The settling is over, or fingers came back during it: every place goes where it is set, at once.
    func endMorph() {
        morphGeneration += 1
        isMorphing = false
        extraRange = nil
        layer.removeAllAnimations()
        for view in subviews { Self.removeAnimations(view.layer) }
        layOutVisible()
    }
}
#endif
