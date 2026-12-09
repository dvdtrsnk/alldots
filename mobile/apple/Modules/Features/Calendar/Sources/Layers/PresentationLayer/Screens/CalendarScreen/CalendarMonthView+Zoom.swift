import SwiftUI

// MARK: - Zoom
extension CalendarMonthView {

    /// Where the months and the scroll are on the screen; read only when a zoom begins or Today is tapped, so it
    /// changes no view.
    final class Frames {
        var months: [String: CGRect] = [:]
        var viewport: CGRect = .zero
        /// How much of the scroll's bottom the bars over it cover.
        var bottomInset: CGFloat = 0
        /// Where today's week is while it is laid out.
        var todayWeek: CGRect?
    }

    /// The point that stays where it is on the screen while the weeks change height: in week `week` of `month`,
    /// `fraction` of the week's height below its top. A point in the month's name above its first week stays as far
    /// above that week (`fraction` negative, in points, which do not grow).
    struct PinchAnchor {
        let month: String
        let week: Int
        let fraction: CGFloat
        let startHeight: CGFloat
        /// How far below the top of the scroll the point stays when the fingers have not moved together.
        let screenY: CGFloat
    }

    /// The height of a week: the one the fingers make while they zoom, the kept one otherwise.
    var rowHeight: CGFloat {
        pinchedRowHeight ?? CalendarMonthZoom.restored(storedRowHeight)
    }

    /// Makes the weeks as tall as the fingers say and scrolls so the anchor stays in place, or moves with the fingers
    /// as far as they moved together.
    func zoom(_ fingers: CalendarMonthPinch.Fingers) {
        if settling != nil {
            // Fingers that come back while the weeks settle zoom on from where the weeks are.
            settling = nil
            pinchAnchor = nil
        }
        let start = pinchAnchor ?? startAnchor(fingersY: fingers.startMiddle)
        pinchAnchor = start
        pinchShift = fingers.middle - fingers.startMiddle
        let height = CalendarMonthZoom.pinched(
            from: start?.startHeight ?? rowHeight,
            startDistance: fingers.startDistance,
            distance: fingers.distance
        )
        pinchedRowHeight = height
        if let start { keep(start, rowHeight: height) }
    }

    /// The weeks going from the height the fingers left them at to the one they rest at.
    struct Settling {
        let startHeight: CGFloat
        let endHeight: CGFloat
        /// The first frame the settling drew, from which it is timed: the frames begin a little after the fingers
        /// lift, and timed from the lift the first would already be far on.
        var start: Date?
    }

    /// The fingers lifted: the weeks go to the height they rest at, frame by frame, the anchor kept in place in each.
    /// An animation of the height would not do: the scroll would animate to where the anchor ends up from where it
    /// laid the weeks out first, and the months would jump. The view keeps the month it named, as the system
    /// Calendar's does, until the months are scrolled.
    func settle() {
        guard let height = pinchedRowHeight else { return }
        settling = Settling(startHeight: height, endHeight: CalendarMonthZoom.resting(height))
    }

    /// One frame of the weeks settling.
    func step(at date: Date) {
        guard var settling else { return }
        let start = settling.start ?? date
        if settling.start == nil {
            settling.start = date
            self.settling = settling
        }
        let progress = CalendarMonthZoom.settled(after: date.timeIntervalSince(start))
        let height = progress < 1 ? settling.startHeight + (settling.endHeight - settling.startHeight) * progress
            : settling.endHeight
        pinchedRowHeight = height
        if let pinchAnchor { keep(pinchAnchor, rowHeight: height) }
        guard progress >= 1 else { return }
        storedRowHeight = Double(settling.endHeight)
        pinchedRowHeight = nil
        self.settling = nil
        pinchAnchor = nil
        pinchShift = 0
    }

    /// The point of the month that lies `CalendarMonthZoom.anchorLift(startHeight:)` above the middle of the
    /// fingers, on the screen; nil when no month on the screen holds it.
    func startAnchor(fingersY: CGFloat) -> PinchAnchor? {
        let viewport = frames.viewport
        guard viewport.height > 0 else { return nil }
        let lift = CalendarMonthZoom.anchorLift(startHeight: rowHeight)
        let point = min(max(fingersY - lift, viewport.minY), viewport.maxY)
        guard let (month, frame) = frames.months.first(where: { $0.value.minY <= point && point < $0.value.maxY })
        else { return nil }
        let local = point - frame.minY - Self.labelHeight
        let weeks = CalendarDates.weeks(ofMonth: month).count
        let week = local < 0 ? 0 : min(Int(local / rowHeight), weeks - 1)
        return PinchAnchor(
            month: month,
            week: week,
            fraction: local < 0 ? local : (local - CGFloat(week) * rowHeight) / rowHeight,
            startHeight: rowHeight,
            screenY: point - viewport.minY
        )
    }

    /// Scrolls so the anchor, with weeks `rowHeight` tall, lies where it lay when the zoom began, moved as far as the
    /// fingers moved together. The scroll is positioned by the anchor's week, which it has laid out, rather than by a
    /// distance from its top, which counts months above that it has only estimated. A week is lined up by a point of
    /// it with the same point of the visible area, so that point is the fraction of the week whose place in the week
    /// and in the area differ as the week's top and the area's do. The area reaches `labelHeight` above the scroll,
    /// under the month's name the negative margin hides.
    func keep(_ anchor: PinchAnchor, rowHeight: CGFloat) {
        let inWeek = anchor.fraction < 0 ? anchor.fraction : anchor.fraction * rowHeight
        let top = anchor.screenY + pinchShift - inWeek + Self.labelHeight
        let room = frames.viewport.height + Self.labelHeight - rowHeight
        guard room > 1 else { return }
        position.scrollTo(id: Self.weekID(anchor.month, anchor.week), anchor: UnitPoint(x: 0.5, y: top / room))
    }

    /// The identity of week `index` of `month`, which a zoom scrolls to.
    static func weekID(_ month: String, _ index: Int) -> String { "\(month)-week-\(index)" }
}
