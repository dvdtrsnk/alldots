import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// How today stands: how many of the habits scheduled for today are done.
struct HabitsSummary: View {

    // MARK: - Dependencies
    let scheduled: Int
    let done: Int

    // MARK: - Body
    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                Circle().stroke(Color.primary.opacity(0.09), lineWidth: 6)
                Circle()
                    .trim(from: 0, to: scheduled == 0 ? 0 : CGFloat(done) / CGFloat(scheduled))
                    .stroke(Color.green, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(MacMetrics.animation, value: done)
            }
            .frame(width: 42, height: 42)
            .padding(3)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("habits.title", bundle: .module).font(.system(size: 24, weight: .bold))
                Text(verbatim: progress).font(MacTypography.body).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacHabitsIdentifiers.summary)
    }

    private var progress: String {
        if scheduled == 0 { return String(localized: "habits.summary.none", bundle: .module) }
        let format = String(localized: "habits.summary.progress", bundle: .module)
        let today = String(localized: "habits.section.today", bundle: .module)
        return "\(today) \(String(format: format, locale: .current, done, scheduled))"
    }
}

/// The name of a section over its lines; the first one of the list also names the days and the columns.
struct HabitSectionHeader: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let today: String
    let layout: HabitGridLayout
    let showsColumns: Bool

    // MARK: - Body
    var body: some View {
        VStack(spacing: 5) {
            HStack(alignment: .bottom, spacing: 0) {
                Text(title, bundle: .module)
                    .font(MacTypography.groupHeader)
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.leading, 8)
                    .frame(width: HabitGridLayout.check + layout.name, alignment: .leading)
                if showsColumns {
                    days
                    Spacer(minLength: 0)
                    column("habits.streak.current")
                    if layout.showsNumbers {
                        column("habits.streak.best")
                        column("habits.column.rate")
                    }
                } else {
                    Spacer(minLength: 0)
                }
            }
            .padding(.trailing, HabitGridLayout.trailing)
            Rectangle().fill(MacColors.separator).frame(height: 1)
        }
        .padding(.bottom, 3)
    }

    private var days: some View {
        HStack(alignment: .bottom, spacing: 0) {
            ForEach(HabitCalendar.days(today: today, count: layout.dayCount, marks: [:])) { cell in
                let isToday = cell.date == today
                VStack(spacing: 1) {
                    Text(verbatim: HabitFormatting.weekdayLetter(HabitCalendar.weekday(cell.date) ?? 0))
                        .foregroundStyle(.tertiary)
                    Text(HabitCalendar.dayOfMonth(cell.date) ?? 0, format: .number)
                        .fontWeight(isToday ? .bold : .regular)
                        .foregroundStyle(isToday ? Theme.Colors.today : Color.secondary)
                }
                .font(.system(size: 10).monospacedDigit())
                .habitDayFrame(cell.date)
                .overlay(alignment: .topLeading) { month(cell) }
            }
        }
        .accessibilityHidden(true)
    }

    /// The month over its first day, and over the first day that shows unless the next month follows at once.
    @ViewBuilder
    private func month(_ cell: HabitCalendar.Cell) -> some View {
        let day = HabitCalendar.dayOfMonth(cell.date) ?? 0
        let first = HabitCalendar.epochDay(today).map { $0 - layout.dayCount + 1 }
        let isFirst = HabitCalendar.epochDay(cell.date) == first
        if day == 1 || (isFirst && day < 28) {
            Text(verbatim: HabitFormatting.month(cell.date))
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(.secondary)
                .fixedSize()
                .offset(x: 6, y: -15)
        }
    }

    private func column(_ title: LocalizedStringKey) -> some View {
        Text(title, bundle: .module)
            .font(.system(size: 11))
            .foregroundStyle(.tertiary)
            .lineLimit(1)
            .frame(width: HabitGridLayout.number, alignment: .trailing)
    }
}
