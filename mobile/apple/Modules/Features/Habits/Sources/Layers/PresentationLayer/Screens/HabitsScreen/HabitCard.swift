import CoreKit
import DesignSystem
import SwiftUI

/// One habit as a card: its name, the streak it is on, the button that completes the day that is open and the last
/// twelve weeks of its days. The card opens the detail of the habit.
struct HabitCard: View {

    // MARK: - Constants
    static let weeks = 12

    // MARK: - Dependencies
    let habit: HabitRow
    let today: String
    let isCompleting: Bool
    let onComplete: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            header
            HabitHeatmap(
                columns: HabitCalendar.columns(
                    today: today,
                    weeks: Self.weeks,
                    marks: HabitCalendar.marks(of: habit.days)
                ),
                cellSize: 14,
                fillsWidth: true,
                summary: heatmapSummary
            )
            .accessibilityIdentifier(HabitsIdentifiers.heatmapPrefix + habit.id)
            footer
        }
        .padding(Theme.Spacing.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .opacity(habit.ended ? Theme.Opacity.dimmed + 0.25 : 1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(HabitsIdentifiers.cardPrefix + habit.id)
    }
}

// MARK: - Subviews
private extension HabitCard {

    var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.small) {
            VStack(alignment: .leading, spacing: 2) {
                Text(habit.name ?? String(localized: "habits.untitled", bundle: .module))
                    .font(.headline)
                    .foregroundStyle(Color.primary)
                    .lineLimit(2)
                HStack(spacing: 4) {
                    Image(systemName: "flame.fill").foregroundStyle(habit.currentStreak > 0 ? .orange : .secondary)
                    Text(streakText).foregroundStyle(Theme.Colors.secondaryText)
                }
                .font(.subheadline)
            }
            Spacer(minLength: 0)
            completeButton
        }
    }

    @ViewBuilder var completeButton: some View {
        if habit.todayMark == .done {
            Image(systemName: "checkmark.circle.fill")
                .font(.title)
                .foregroundStyle(.green)
                .accessibilityLabel(Text("habits.completed", bundle: .module))
        } else if habit.openDay != nil {
            Button(action: onComplete) {
                Image(systemName: "circle").font(.title).foregroundStyle(Theme.Colors.appAccent)
            }
            .buttonStyle(.plain)
            .disabled(isCompleting)
            .accessibilityLabel(Text("habits.complete", bundle: .module))
            .accessibilityIdentifier(HabitsIdentifiers.completePrefix + habit.id)
        }
    }

    var footer: some View {
        HStack {
            Text(
                String(
                    format: String(localized: "habits.card.best", bundle: .module),
                    locale: .current,
                    habit.bestStreak
                )
            )
            Spacer(minLength: 0)
            Text(HabitFormatting.percent(habit.rate30))
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
    }

    var streakText: String {
        String(format: String(localized: "habits.card.streak", bundle: .module), locale: .current, habit.currentStreak)
    }

    var heatmapSummary: String {
        let done = HabitCalendar.count(.done, in: habit.days, today: today, weeks: Self.weeks)
        let missed = HabitCalendar.count(.missed, in: habit.days, today: today, weeks: Self.weeks)
        return String(
            format: String(localized: "habits.heatmap.summary", bundle: .module),
            locale: .current,
            Self.weeks,
            done,
            missed
        )
    }
}
