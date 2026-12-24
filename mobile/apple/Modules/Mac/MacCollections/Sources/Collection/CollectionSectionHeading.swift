import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The heading of a group of rows: a triangle that folds them, the mark and the name of the group and how many items
/// it has. Under the pointer it offers to add an item to the group and, for an area of the projects, to change it.
struct CollectionSectionHeading: View {

    // MARK: - Dependencies
    let section: CollectionSection
    /// Nil for a heading that does not fold, as a board's.
    var isExpanded: Bool?
    var toggle: () -> Void = {}
    var add: (() -> Void)?
    var edit: (() -> Void)?
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Group {
                if let isExpanded {
                    Button(action: toggle) { name }
                        .buttonStyle(.plain)
                        .accessibilityValue(Text(
                            isExpanded ? "section.expanded" : "section.collapsed",
                            bundle: .module
                        ))
                } else {
                    name.accessibilityElement(children: .combine)
                }
            }
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(MacCollectionsIdentifiers.sectionPrefix + section.id)
            if isHovering { buttons }
        }
        .onHover { isHovering = $0 }
        .contextMenu {
            if let edit { Button(action: edit) { Text("area.edit.title", bundle: .module) } }
            if let add { Button(action: add) { Text("collection.new", bundle: .module) } }
        }
    }
}

// MARK: - Subviews
private extension CollectionSectionHeading {

    var name: some View {
        HStack(spacing: 7) {
            if let isExpanded {
                Image(systemName: "chevron.right")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
                    .frame(width: 14)
                    .accessibilityHidden(true)
            }
            mark
            Text(verbatim: title).font(MacTypography.bodyStrong).foregroundStyle(titleColor).lineLimit(1)
            Text(verbatim: String(section.rows.count))
                .font(MacTypography.caption)
                .foregroundStyle(.tertiary)
                .monospacedDigit()
        }
        .frame(minHeight: 26)
        .contentShape(.rect)
    }

    @ViewBuilder var mark: some View {
        if let tint = Color(macHex: section.color) {
            if let icon = section.icon {
                AreaIcon(icon: icon, color: tint, size: 18)
            } else {
                Circle().fill(tint).frame(width: 9, height: 9)
            }
        }
    }

    @ViewBuilder var buttons: some View {
        HStack(spacing: 0) {
            if let edit {
                Button(action: edit) { Image(systemName: "ellipsis") }
                    .macHelp(Text("area.edit.title", bundle: .module))
                    .accessibilityIdentifier(MacCollectionsIdentifiers.sectionEditPrefix + section.id)
            }
            if let add {
                Button(action: add) { Image(systemName: "plus") }
                    .macHelp(Text("collection.new", bundle: .module))
                    .accessibilityIdentifier(MacCollectionsIdentifiers.sectionAddPrefix + section.id)
            }
        }
        .buttonStyle(.macIcon)
    }

    var title: String { section.title() }

    var titleColor: Color {
        let isToday = section.kind == .day && FieldFormat().isToday(section.key)
        return isToday ? Theme.Colors.today : .primary
    }
}
