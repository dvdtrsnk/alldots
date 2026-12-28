import CoreKit
import DesignSystem
import SwiftUI

/// How today stands across the running habits: how many of those scheduled for today are done.
struct HabitsSummaryCard: View {

    // MARK: - Dependencies
    let scheduled: Int
    let done: Int

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.medium) {
            ZStack {
                Circle().stroke(Color.secondary.opacity(0.2), lineWidth: 8)
                Circle()
                    .trim(from: 0, to: scheduled == 0 ? 0 : CGFloat(done) / CGFloat(scheduled))
                    .stroke(Color.green, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 56, height: 56)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("habits.summary.title", bundle: .module).font(.headline)
                Text(progress).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText)
            }
            Spacer(minLength: 0)
        }
        .padding(Theme.Spacing.medium)
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(HabitsIdentifiers.summary)
    }
}

// MARK: - Subviews
private extension HabitsSummaryCard {

    var progress: String {
        if scheduled == 0 { return String(localized: "habits.summary.none", bundle: .module) }
        return String(
            format: String(localized: "habits.summary.progress", bundle: .module),
            locale: .current,
            done,
            scheduled
        )
    }
}
