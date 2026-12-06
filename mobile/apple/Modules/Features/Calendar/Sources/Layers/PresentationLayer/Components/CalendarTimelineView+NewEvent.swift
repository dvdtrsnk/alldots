import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Zoom and new event
extension CalendarTimelineView {

    /// The id a details sheet grows out of the block under: none for a block on a page beside the shown day or one
    /// that cannot be touched.
    func zoomSource(_ item: CalendarItem, interactive: Bool) -> String? {
        guard zoomable, interactive else { return nil }
        return item.id
    }

    /// The new event a long press holds, an hour long, lifted under the finger at the full width of the day until it
    /// is let go of, and drawn in place while its sheet is open.
    @ViewBuilder
    func newEventBlock(width: CGFloat) -> some View {
        if let newEvent, newEvent.day == day.date {
            let end = min(newEvent.startMinutes + CalendarNewEvent.length, CalendarGeometry.minutesPerDay)
            let height = geometry.blockHeight(start: newEvent.startMinutes, end: end)
            CalendarTimedItemView(
                item: CalendarItem(
                    id: CalendarNewEvent.itemId,
                    kind: .event,
                    title: String(localized: "calendar.newEvent", bundle: .module),
                    color: "",
                    date: day.date,
                    allDay: false,
                    startMinutes: newEvent.startMinutes,
                    endMinutes: end,
                    hasEnd: true,
                    editable: false
                ),
                selected: true,
                dropTarget: false,
                dragging: !newEvent.opened,
                range: (newEvent.startMinutes, end),
                height: height,
                onToggle: { _, _ in },
                onSkip: { _, _ in },
                onOpenTask: { _ in }
            )
            .frame(width: max(width - 2, 0), height: height)
            .scaleEffect(newEvent.opened ? 1 : 1.02)
            .padding(.leading, CalendarGeometry.gutter)
            .padding(.top, geometry.y(minutes: newEvent.startMinutes))
            .allowsHitTesting(false)
            .transition(.opacity.combined(with: .scale(scale: 0.92)))
            .animation(.snappy(duration: 0.18), value: newEvent.startMinutes)
            .zIndex(200)
        }
    }
}
