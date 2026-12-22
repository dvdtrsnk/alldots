import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One habit of the list: the circle that completes its open day, its name, its last days, its streaks and its success
/// rate.
struct HabitLine: View {

    // MARK: - Dependencies
    let habit: HabitRow
    let today: String
    let layout: HabitGridLayout
    let isCompleting: Bool
    let isSelected: Bool
    let complete: () -> Void
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            HabitCheck(habit: habit, today: today, isCompleting: isCompleting, complete: complete)
                .frame(width: HabitGridLayout.check)
            Text(verbatim: habit.title)
                .font(.system(size: 13.5))
                .lineLimit(1)
                .help(habit.title)
                .padding(.trailing, 12)
                .frame(width: layout.name, alignment: .leading)
            days
            Spacer(minLength: 0)
            streak.frame(width: HabitGridLayout.number, alignment: .trailing).accessibilityHidden(true)
            if layout.showsNumbers {
                Text(habit.bestStreak, format: .number)
                    .frame(width: HabitGridLayout.number, alignment: .trailing)
                    .accessibilityHidden(true)
                Text(verbatim: HabitFormatting.percent(habit.rate30))
                    .frame(width: HabitGridLayout.number, alignment: .trailing)
                    .accessibilityHidden(true)
            }
        }
        .font(MacTypography.body.monospacedDigit())
        .foregroundStyle(habit.ended ? .secondary : .primary)
        .padding(.trailing, HabitGridLayout.trailing)
        .frame(height: 36)
        .macRow(isSelected: isSelected)
        .onTapGesture(perform: open)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: "\(habit.title), \(habit.streakText)"))
        .accessibilityValue(Text(verbatim: habit.spokenSummary(today: today)))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, open)
        .accessibilityIdentifier(MacHabitsIdentifiers.rowPrefix + habit.id)
    }
}

// MARK: - Subviews
private extension HabitLine {

    var days: some View {
        let cells = HabitCalendar.days(
            today: today, count: layout.dayCount, marks: HabitCalendar.marks(of: habit.days)
        )
        return HStack(spacing: 0) {
            ForEach(cells) { cell in
                HabitDayCell(cell: cell, isOpen: cell.date == habit.openDay && !isCompleting, complete: complete)
                    .habitDayFrame(cell.date)
            }
        }
        .opacity(habit.ended ? 0.5 : 1)
        .accessibilityHidden(true)
    }

    var streak: some View {
        HStack(spacing: 3) {
            Image(systemName: "flame.fill")
                .font(.system(size: 11))
                .foregroundStyle(habit.currentStreak > 0 ? Color.orange : Color.secondary.opacity(0.4))
            Text(habit.currentStreak, format: .number)
        }
        .help(habit.streakText)
    }
}

/// One day of a habit in the list. The open day is a button that completes it.
private struct HabitDayCell: View {

    // MARK: - Dependencies
    let cell: HabitCalendar.Cell
    let isOpen: Bool
    let complete: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        if isOpen {
            Button(action: complete) {
                HabitSquare(mark: cell.mark, size: HabitGridLayout.square)
                    .overlay {
                        if isHovering {
                            Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.green)
                        }
                    }
                    .frame(width: HabitGridLayout.cell, height: HabitGridLayout.cell)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .macHover($isHovering)
            .help(cell.summary)
        } else {
            HabitSquare(mark: cell.mark, size: HabitGridLayout.square).help(cell.summary)
        }
    }
}

// MARK: - Frame
extension View {

    /// The place of a day in the list, with the gap before a Monday; the header and the lines share it.
    func habitDayFrame(_ day: String) -> some View {
        frame(width: HabitGridLayout.cell)
            .padding(.leading, HabitCalendar.weekday(day) == 0 ? HabitGridLayout.weekGap : 0)
    }
}

/// The circle of a habit: full when today is done, to press while a day is open, and nothing on a free day.
struct HabitCheck: View {

    // MARK: - Dependencies
    let habit: HabitRow
    let today: String
    let isCompleting: Bool
    let complete: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        if habit.todayMark == .done {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
                .font(.system(size: 17))
                .accessibilityLabel(Text("habits.completed", bundle: .module))
                .help(Text("habits.completed", bundle: .module))
        } else if habit.openDay != nil {
            let showsMark = isHovering || isCompleting
            Button(action: complete) {
                Image(systemName: showsMark ? "checkmark.circle" : "circle")
                    .font(.system(size: 17))
                    .foregroundStyle(showsMark ? Color.green : Theme.Colors.appAccent)
                    .opacity(isCompleting ? 0.5 : 1)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .disabled(isCompleting)
            .macHover($isHovering)
            .macHelp(Text(verbatim: habit.completeText(today: today)))
            .accessibilityIdentifier(MacHabitsIdentifiers.completePrefix + habit.id)
        } else {
            Color.clear.frame(width: 17, height: 17)
        }
    }
}
