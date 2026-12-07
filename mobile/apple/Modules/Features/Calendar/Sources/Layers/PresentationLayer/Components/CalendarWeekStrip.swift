import SwiftUI

/// The weeks as pages, Monday first, on the week of the selected day. A swipe moves the weeks with the finger;
/// when it lifts past half the strip, or after a short fast flick, the strip turns to the neighbouring week, never
/// further, and shows the same weekday there. A tap shows that day. The selected day's capsule shrinks away from the
/// old day as it grows on the new one.
struct CalendarWeekStrip: View {

    // MARK: - Dependencies
    let selectedDay: String
    let today: String
    let onPick: (String) -> Void
    let onPage: (Int) -> Void

    // MARK: - State
    @State private var selection: CalendarStripDay.Selection

    // MARK: - Init
    init(selectedDay: String, today: String, onPick: @escaping (String) -> Void, onPage: @escaping (Int) -> Void) {
        self.selectedDay = selectedDay
        self.today = today
        self.onPick = onPick
        self.onPage = onPage
        _selection = State(initialValue: CalendarStripDay.Selection(day: selectedDay, today: today))
    }

    // MARK: - Body
    var body: some View {
        CalendarPager(
            current: CalendarDates.monday(of: selectedDay),
            neighbour: { CalendarDates.shifted($0, by: $1 * 7) },
            isEnabled: true,
            settling: .week,
            onTurn: { onPage($0 * 7) },
            page: week
        )
        .fixedSize(horizontal: false, vertical: true)
        .onChange(of: selectedDay) { selection.day = selectedDay }
        .onChange(of: today) { selection.today = today }
    }
}

// MARK: - Subviews
private extension CalendarWeekStrip {

    func week(_ monday: String) -> some View {
        HStack(spacing: 0) {
            ForEach((0..<7).map { CalendarDates.shifted(monday, by: $0) }, id: \.self) { day in
                CalendarStripDay(day: day, selection: selection, onPick: onPick)
            }
        }
        .padding(.horizontal, Self.inset)
    }
}

// MARK: - Layout
extension CalendarWeekStrip {

    /// The room the strip leaves at each side.
    static let inset: CGFloat = 8

    /// How much wider a row of days filling `width` is than the strip's days inside its side insets.
    static func widening(in width: CGFloat) -> CGFloat {
        let strip = width - inset * 2
        return strip > 0 ? width / strip : 1
    }
}
