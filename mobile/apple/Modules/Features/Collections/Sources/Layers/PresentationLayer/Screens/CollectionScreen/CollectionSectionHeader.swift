import CoreKit
import DesignSystem
import SwiftUI

/// The heading of a group of rows: a status or a tag with its color, a day or month, a letter, the server's own
/// wording for items before today and items without a value, or the items holding no tag. A heading that collapses
/// its rows shows a chevron pointing down while they are shown.
struct CollectionSectionHeader: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let format: FieldFormat
    /// Whether the rows under a collapsible heading are shown; nil for a heading that does not collapse.
    var isExpanded: Bool?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            if let tint = Color(hex: section.color) {
                Circle().fill(tint).frame(width: 8, height: 8)
            }
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(titleColor)
            if let isExpanded {
                Spacer(minLength: Theme.Spacing.small)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
            }
        }
        .textCase(nil)
    }
}

// MARK: - Subviews
private extension CollectionSectionHeader {

    var title: String {
        switch section.kind {
        case .none: ""
        case .option, .past: section.label
        case .noValue: section.label.isEmpty ? String(localized: "section.noValue", bundle: .module) : section.label
        case .unsorted: String(localized: "section.unsorted", bundle: .module)
        case .day: format.day(section.key)
        case .month: format.month(section.key)
        case .letter: section.key
        }
    }

    var titleColor: Color {
        let isToday = section.kind == .day && format.isToday(section.key)
        return isToday ? Theme.Colors.destructive : .primary
    }
}

/// The heading of a collapsible section: shows or hides the section's rows when tapped.
struct CollectionSectionHeading: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let format: FieldFormat
    let isExpanded: Bool
    let toggle: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: toggle) {
            CollectionSectionHeader(section: section, format: format, isExpanded: isExpanded)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(Text(isExpanded ? "section.expanded" : "section.collapsed", bundle: .module))
        .accessibilityIdentifier(CollectionsIdentifiers.sectionPrefix + section.id)
    }
}
