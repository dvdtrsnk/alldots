import MacKit
import SwiftUI

/// How the habit goes on each weekday, Monday first; a weekday the schedule never gives has an empty bar.
struct HabitWeekdays: View {

    // MARK: - Constants
    private static let height: CGFloat = 72

    // MARK: - Dependencies
    let rates: [Double?]

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("habits.weekdays", bundle: .module).font(MacTypography.bodyStrong)
            HStack(alignment: .bottom, spacing: 10) {
                ForEach(Array(rates.enumerated()), id: \.offset) { index, share in
                    bar(index, share)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .macCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacHabitsIdentifiers.weekdays)
    }

    private func bar(_ index: Int, _ share: Double?) -> some View {
        VStack(spacing: 5) {
            Text(verbatim: HabitFormatting.percent(share))
                .font(MacTypography.caption.monospacedDigit())
                .foregroundStyle(share == nil ? .tertiary : .primary)
            ZStack(alignment: .bottom) {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small, style: .continuous)
                    .fill(Color.primary.opacity(MacMetrics.Fill.hover))
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small, style: .continuous)
                    .fill(Color.green.opacity(0.85))
                    .frame(height: Self.height * CGFloat(share ?? 0))
            }
            .frame(height: Self.height)
            Text(verbatim: HabitFormatting.weekdayShort(index))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(HabitFormatting.weekdayName(index)) \(HabitFormatting.percent(share))"))
    }
}
