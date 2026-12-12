import DesignSystem
import SwiftUI

/// One day of the week strip: its weekday, and its number in the selection's capsule when it is the selected day.
/// The day reads the selection itself rather than being handed it, so that it follows a change of selection even
/// when the pager does not build its week again: a lazy stack can keep showing a page it last laid out while it lays
/// out others for a scroll offset it has not caught up with.
struct CalendarStripDay: View {

    // MARK: - Dependencies
    let day: String
    let selection: Selection
    let onPick: (String) -> Void

    /// Where a change of zoom finds the places it moves between.
    @Environment(\.calendarZoomMeasures)
    private var zoomMeasures
    /// How far a change of zoom has moved the strip from where it rests, which the measure of its day leaves out.
    @Environment(\.calendarZoomStripShift)
    private var zoomStripShift

    // MARK: - Body
    var body: some View {
        let isSelected = day == selection.day
        let isToday = day == selection.today
        let isMarked = isSelected || isToday
        VStack(spacing: 4) {
            Text(CalendarDates.weekdayShort(CalendarDates.isoWeekday(day)))
                .font(.caption2)
                .foregroundStyle(.secondary)
            Button { onPick(day) } label: {
                Text("\(CalendarDates.dayNumber(day))")
                    .font(.callout.weight(isMarked ? .semibold : .regular))
                    .foregroundStyle(numberStyle(isSelected: isSelected, isToday: isToday))
                    // A capsule round the number, as the diary's axis selects its periods; wider than it is tall even
                    // round a one-digit number, so that it never turns into a circle.
                    .padding(.horizontal, Self.capsulePadding)
                    .frame(minWidth: Self.capsuleWidth, minHeight: Self.capsuleHeight)
                    .background(capsule(isSelected: isSelected))
                    .measuresZoomFrame(if: isSelected) {
                        zoomMeasures?.stripDay = $0.offsetBy(dx: 0, dy: -zoomStripShift)
                    }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(CalendarDates.dayTitle(day))
            .accessibilityIdentifier(CalendarIdentifiers.day(day))
        }
        .frame(maxWidth: .infinity)
        .animation(.easeOut(duration: Self.growing), value: isSelected)
    }
}

// MARK: - Selection
extension CalendarStripDay {

    /// The selected day and today, shared by every day of the strip.
    @Observable
    @MainActor
    final class Selection {

        var day: String
        var today: String

        init(day: String, today: String) {
            self.day = day
            self.today = today
        }
    }
}

// MARK: - Private
private extension CalendarStripDay {

    func numberStyle(isSelected: Bool, isToday: Bool) -> AnyShapeStyle {
        // The selected day's capsule carries white digits; today is in the app's gold.
        if isSelected { return AnyShapeStyle(Color.white) }
        if isToday { return AnyShapeStyle(Theme.Colors.today) }
        return CalendarDates.isoWeekday(day) >= 6 ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary)
    }

    /// The capsule behind a day's number, in the app's selection colour: whole on the selected day, shrunk and hidden
    /// on the others. As in the system Calendar, both start at once: the old day's capsule shrinks to half and fades
    /// quickly, while the new day's grows from half and fades in over a little longer.
    func capsule(isSelected: Bool) -> some View {
        Capsule()
            .fill(day == selection.today ? Theme.Colors.today : Theme.Colors.selection)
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
    /// The least width of the capsule, which a two-digit number fills.
    static let capsuleWidth: CGFloat = 46
}
