import DesignSystem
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

    /// Where a change of zoom finds the places it moves between.
    @Environment(\.calendarZoomMeasures)
    private var zoomMeasures
    /// How far a change of zoom has moved the strip from where it rests, which the measure of its day leaves out.
    @Environment(\.calendarZoomStripShift)
    private var zoomStripShift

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
    }
}

// MARK: - Subviews
private extension CalendarWeekStrip {

    func week(_ monday: String) -> some View {
        HStack(spacing: 0) {
            ForEach((0..<7).map { CalendarDates.shifted(monday, by: $0) }, id: \.self) { day in
                VStack(spacing: 4) {
                    Text(CalendarDates.weekdayShort(CalendarDates.isoWeekday(day)))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    Button { onPick(day) } label: {
                        Text("\(CalendarDates.dayNumber(day))")
                            .font(.callout.weight(day == selectedDay || day == today ? .semibold : .regular))
                            .foregroundStyle(numberStyle(day))
                            // A capsule round the number, as the diary's axis selects its periods.
                            .padding(.horizontal, Self.capsulePadding)
                            .frame(minWidth: Self.capsuleHeight, minHeight: Self.capsuleHeight)
                            .background(capsule(day))
                            .measuresZoomFrame(if: day == selectedDay) {
                                zoomMeasures?.stripDay = $0.offsetBy(dx: 0, dy: -zoomStripShift)
                            }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(CalendarDates.dayTitle(day))
                    .accessibilityIdentifier(CalendarIdentifiers.day(day))
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, Self.inset)
        .animation(.easeOut(duration: Self.growing), value: selectedDay)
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

// MARK: - Private
private extension CalendarWeekStrip {

    func numberStyle(_ day: String) -> AnyShapeStyle {
        // The selected day's capsule carries white digits; today is in the app's gold.
        if day == selectedDay { return AnyShapeStyle(Color.white) }
        if day == today { return AnyShapeStyle(Theme.Colors.today) }
        return CalendarDates.isoWeekday(day) >= 6 ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary)
    }

    /// The capsule behind a day's number, in the app's selection colour: whole on the selected day, shrunk and hidden
    /// on the others. As in the system Calendar, both start at once: the old day's capsule shrinks to half and fades
    /// quickly, while the new day's grows from half and fades in over a little longer.
    func capsule(_ day: String) -> some View {
        let isSelected = day == selectedDay
        return Capsule()
            .fill(Theme.Colors.selection)
            .scaleEffect(isSelected ? 1 : Self.shrunk)
            .opacity(isSelected ? 1 : 0)
            .animation(
                isSelected ? .easeOut(duration: Self.growing) : .easeIn(duration: Self.shrinking),
                value: isSelected
            )
    }

    /// How small an unselected day's capsule is: a capsule shrinks to it and grows from it.
    static let shrunk = 0.5
    /// How long the old day's capsule takes to shrink away and the new one's to grow, measured on the system Calendar.
    static let shrinking = 0.09
    static let growing = 0.17
    /// The height of the selected day's capsule and the room between its number and its ends.
    static let capsuleHeight: CGFloat = 34
    static let capsulePadding: CGFloat = 12
}
