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
            if let icon = section.icon, let tint = Color(hex: section.color) {
                AreaIcon(icon: icon, color: tint, size: 22)
            } else if let tint = Color(hex: section.color) {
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

/// The heading of a collapsible section: shows or hides the section's rows when tapped, and where `edit` is given it
/// opens the sheet of the area the section stands for when held.
struct CollectionSectionHeading: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let format: FieldFormat
    let isExpanded: Bool
    var edit: (() -> Void)?
    let toggle: () -> Void

    // MARK: - Body
    var body: some View {
        CollectionSectionHeader(section: section, format: format, isExpanded: isExpanded)
            .contentShape(Rectangle())
            .onTapGesture(perform: toggle)
            .onLongPressGesture(minimumDuration: 0.4) { edit?() }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits([.isHeader, .isButton])
            .modifier(AreaEditAccessibilityAction(edit: edit))
            .accessibilityAction(.default, toggle)
        .accessibilityValue(Text(isExpanded ? "section.expanded" : "section.collapsed", bundle: .module))
        .accessibilityIdentifier(CollectionsIdentifiers.sectionPrefix + section.id)
    }
}

/// The named VoiceOver action that opens the area sheet, present only for a section that has one.
private struct AreaEditAccessibilityAction: ViewModifier {

    // MARK: - Dependencies
    let edit: (() -> Void)?

    // MARK: - Body
    @ViewBuilder
    func body(content: Content) -> some View {
        if let edit {
            content.accessibilityAction(named: Text("area.edit.title", bundle: .module), edit)
        } else {
            content
        }
    }
}
