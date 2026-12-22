import DesignSystem
import MacKit
import SwiftUI

/// The heading of a section, a week or a quarter that opens and closes it. The chevron hangs in the margin, so the
/// headings, the rows and the notes under them share one leading edge.
struct JournalFoldHeader: View {

    // MARK: - Dependencies
    let title: Text
    var count: Int?
    /// The days or months it spans, at the trailing edge.
    var span: String?
    /// Whether it holds today, as the axis marks today's periods.
    var isCurrent = false
    let isOpen: Bool
    let identifier: String
    let onToggle: () -> Void
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - Body
    var body: some View {
        Button {
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { onToggle() }
        } label: {
            HStack(spacing: MacMetrics.Spacing.small) {
                chevron
                title
                    .font(MacTypography.sectionTitle)
                    .foregroundStyle(isCurrent ? Theme.Colors.today : Color.primary)
                if let count { JournalCount(count: count) }
                Spacer(minLength: MacMetrics.Spacing.medium)
                if let span {
                    Text(verbatim: span).font(MacTypography.body).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            .frame(minHeight: Self.height)
            .padding(.horizontal, MacMetrics.Spacing.small)
            .macRow()
        }
        .buttonStyle(.plain)
        .padding(.leading, -Self.hang)
        .padding(.trailing, -MacMetrics.Spacing.small)
        .accessibilityValue(Text(isOpen ? "journal.week.expanded" : "journal.week.collapsed", bundle: .module))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(identifier)
    }

    private var chevron: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
            .rotationEffect(.degrees(isOpen ? 90 : 0))
            .frame(width: Self.chevronWidth)
            .accessibilityHidden(true)
    }

    private static let height: CGFloat = 34
    private static let chevronWidth: CGFloat = 12
    /// How far the heading reaches into the margin: the chevron with the room on both sides of it.
    private static let hang = chevronWidth + 2 * MacMetrics.Spacing.small
}

/// How many rows a section has.
struct JournalCount: View {

    let count: Int

    var body: some View {
        Text(verbatim: String(count))
            .font(.system(size: 11.5, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 1.5)
            .background(Color.primary.opacity(0.07), in: .capsule)
            .contentTransition(.numericText())
    }
}
