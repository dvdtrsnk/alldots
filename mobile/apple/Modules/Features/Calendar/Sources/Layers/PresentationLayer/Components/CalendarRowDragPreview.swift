import CoreKit
import SwiftUI

/// Where a task lifted out of its event would land if it were let go of now.
enum CalendarRowLanding: Equatable {

    /// Over its own event, where it stays.
    case ownEvent
    /// Into another event.
    case event(id: String)
    /// Into the all-day row, without a time.
    case allDay
    /// On the timeline at `start`, a quarter hour, out of every event.
    case time(start: Int)
}

/// Where the finger carrying a task out of its event is, in the day view's space. It changes on every frame of the
/// drag, so only `CalendarRowDragPreview` reads it.
@MainActor
@Observable
final class CalendarRowCarry {

    var location: CGPoint?
    /// The row a long press lifted, and whether the finger has since carried the task away from it.
    var row: CalendarCarriedRow?

    /// A long press lifted the task of `row`: the row stands out in its event, showing it can be carried.
    func lift(_ row: CalendarTaskRowFrame) {
        location = nil
        self.row = CalendarCarriedRow(key: Self.key(eventId: row.eventId, taskId: row.taskId), away: false)
    }

    /// The finger carrying the task of `row` is at `location`; once it leaves the row, the task is on its way.
    func carry(_ row: CalendarTaskRowFrame, at location: CGPoint) {
        self.location = location
        let key = Self.key(eventId: row.eventId, taskId: row.taskId)
        let away = self.row?.away == true || !row.frame.insetBy(dx: -Self.slack, dy: -Self.slack).contains(location)
        let carried = CalendarCarriedRow(key: key, away: away)
        if self.row != carried { self.row = carried }
    }

    func stop() {
        location = nil
        if row != nil { row = nil }
    }

    /// How far the finger may stray from the row before the task counts as carried away from it.
    static let slack: CGFloat = 8

    static func key(eventId: String, taskId: String) -> String { "\(eventId)/\(taskId)" }
}

/// The task row of an event a long press holds, `eventId/taskId`: standing out while the finger is still on it, faint
/// once the finger has carried the task away.
struct CalendarCarriedRow: Equatable {

    let key: String
    let away: Bool
}

// MARK: - Environment
extension EnvironmentValues {

    /// The task row of an event a long press holds, which the event draws standing out or faint.
    @Entry var calendarCarriedTaskRow: CalendarCarriedRow?
}

/// The task a drag carries out of its event, drawn where it would land: as a block at the quarter hour it would be
/// planned at, with the time in the gutter; as a card under the finger over the all-day row; and over another event
/// as a card under the finger while that event is outlined. Over its own event the card is faint, as nothing changes
/// there. It takes no touches and fills the day view, so its places are the day view's.
struct CalendarRowDragPreview: View {

    // MARK: - Dependencies
    let row: CalendarTaskRowFrame
    let carry: CalendarRowCarry
    /// The event the task is carried out of, whose colour it wears.
    let host: CalendarItem?
    let day: String
    let geometry: CalendarGeometry
    /// Where the timeline's midnight is now, which moves as the day scrolls, and how wide the day is, in the day
    /// view's space.
    let timelineTop: () -> CGFloat
    let width: CGFloat
    let landing: (CGPoint) -> CalendarRowLanding?
    let eventFrame: (String) -> CGRect?

    // MARK: - Body
    var body: some View {
        // Still on its row the task is only held, which the row itself shows.
        let place = carry.row?.away == true
            ? carry.location.flatMap { location in landing(location).map { (location, $0) } } : nil
        ZStack(alignment: .topLeading) {
            if let (location, landing) = place {
                switch landing {
                case .time(let start):
                    block(start: start)
                case .allDay:
                    card(note: Text("calendar.allDay", bundle: .module), at: location)
                case .event(let id):
                    outline(id)
                    card(note: Text("calendar.dropInto", bundle: .module), at: location)
                case .ownEvent:
                    card(note: nil, at: location).opacity(0.55)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .animation(.snappy(duration: 0.16), value: place?.1)
        .sensoryFeedback(.selection, trigger: place?.1) { old, new in old != nil && new != nil }
        .allowsHitTesting(false)
    }
}

// MARK: - Subviews
private extension CalendarRowDragPreview {

    var tint: Color { host?.tint ?? CalendarItem.fallbackTint }

    /// The task as the block it would become, the minutes it would start at in the gutter beside it.
    func block(start: Int) -> some View {
        let end = start + CalendarRowDragPreview.shortBlockMinutes
        let top = timelineTop() + geometry.y(minutes: start)
        let item = CalendarItem(
            id: row.taskId, kind: .task, title: row.title, color: host?.color ?? "#8E8E93", date: day,
            allDay: false, startMinutes: start, endMinutes: end, done: row.done
        )
        let height = geometry.blockHeight(of: item, start: start, end: end)
        return ZStack(alignment: .topLeading) {
            // Only the minutes, as the system Calendar labels a held block; on the full hour its own label says it.
            if start % 60 != 0 {
                Text(CalendarDates.minuteLabel(minutes: start))
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.primary)
                    .frame(width: CalendarGeometry.gutter - 6, alignment: .trailing)
                    .offset(y: top - 7)
            }
            CalendarTimedItemView(
                item: item, selected: true, dropTarget: false, dragging: true, range: (start, end), height: height,
                onToggle: { _, _ in }, onSkip: { _, _ in }, onOpenTask: { _ in }
            )
            .frame(width: max(width - CalendarGeometry.gutter - 10, 0), height: height)
            .offset(x: CalendarGeometry.gutter, y: top)
        }
    }

    /// The task as a small card just above the finger, as it would sit in the all-day row or in an event.
    func card(note: Text?, at location: CGPoint) -> some View {
        HStack(spacing: 6) {
            Image(systemName: row.done ? "smallcircle.filled.circle" : "circle")
                .font(.caption)
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                if let note {
                    note.font(.caption2).opacity(0.85).lineLimit(1)
                }
            }
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: 200, alignment: .leading)
        .fixedSize()
        .background(tint, in: RoundedRectangle(cornerRadius: 6))
        .shadow(color: .black.opacity(0.25), radius: 8, y: 3)
        .position(x: location.x, y: location.y - Self.cardLift)
    }

    /// The event the task would go into, outlined in its colour.
    @ViewBuilder
    func outline(_ id: String) -> some View {
        if let frame = eventFrame(id) {
            RoundedRectangle(cornerRadius: 6)
                .strokeBorder(tint, lineWidth: 2)
                .frame(width: frame.width, height: frame.height)
                .offset(x: frame.minX, y: frame.minY)
        }
    }
}

// MARK: - Constants
extension CalendarRowDragPreview {

    /// How long a task without an end is drawn, as the shared layer plans it.
    static let shortBlockMinutes = 30
    /// The quarter hours a dropped task is planned at, as the shared layer snaps it.
    static let stepMinutes = 15
    /// How far above the finger the card floats, so the finger does not hide it.
    static let cardLift: CGFloat = 30

    /// `minutes` of the day snapped to the nearest quarter hour, so that a block of the short length still ends on
    /// the day, as the shared layer plans a dropped task.
    static func snapped(_ minutes: Int) -> Int {
        let steps = Int((Double(minutes) / Double(stepMinutes)).rounded())
        return min(max(steps * stepMinutes, 0), CalendarGeometry.minutesPerDay - shortBlockMinutes)
    }
}
