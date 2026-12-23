import CoreKit
import MacKit
import SwiftUI

/// The numbers of a habit: its streaks with how often it was done, and how it went lately.
struct HabitNumbers: View {

    // MARK: - Dependencies
    let habit: HabitRow

    // MARK: - Body
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                streaks
                rates
            }
            VStack(spacing: 12) {
                streaks
                rates
            }
        }
    }
}

// MARK: - Subviews
private extension HabitNumbers {

    var streaks: some View {
        let isRunning = habit.currentStreak > 0
        return card("habits.streak.current") {
            number(habit.currentStreak.formatted(), "habits.streak.now", "flame.fill", isRunning ? .orange : .gray)
            number(habit.bestStreak.formatted(), "habits.streak.best", "trophy.fill", .yellow)
            number(habit.doneCount.formatted(), "habits.done.count", "checkmark.circle.fill", .green)
        }
    }

    var rates: some View {
        card("habits.rate") {
            number(HabitFormatting.percent(habit.rate30), "habits.rate.30")
            number(HabitFormatting.percent(habit.rate90), "habits.rate.90")
            number(HabitFormatting.percent(habit.rateAll), "habits.rate.all")
        }
    }

    func card(_ title: LocalizedStringKey, @ViewBuilder numbers: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title, bundle: .module).font(MacTypography.bodyStrong)
            HStack(spacing: 12, content: numbers)
        }
        .padding(14)
        .frame(minWidth: 330, maxWidth: .infinity, alignment: .leading)
        .habitCard()
    }

    func number(_ value: String, _ title: LocalizedStringKey, _ symbol: String? = nil, _ tint: Color = .clear)
        -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                if let symbol {
                    Image(systemName: symbol).font(.system(size: 13)).foregroundStyle(tint).accessibilityHidden(true)
                }
                Text(verbatim: value).font(.system(size: 20, weight: .semibold).monospacedDigit())
            }
            Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Card
extension View {

    /// The surface of a group on the page of a habit.
    func habitCard() -> some View {
        background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium).strokeBorder(MacColors.separator, lineWidth: 1)
            }
    }
}
