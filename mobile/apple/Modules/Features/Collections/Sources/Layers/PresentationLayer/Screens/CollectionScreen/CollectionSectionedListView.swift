import CoreKit
import DesignSystem
import SwiftUI

/// The list of a collection sectioned by its declared property, whose rows move between the sections by drag and drop.
/// A system list keeps a drag among its own rows to itself and takes the drop only in the section it started from, so
/// the sections are cards on a scroll view as a grouped list draws them, and each section takes the rows dropped on
/// it, its heading included.
struct CollectionSectionedListView: View {

    // MARK: - Dependencies
    let sections: [CollectionSection]
    let appearance: CollectionAppearance
    let hasMore: Bool
    @Binding var collapsed: Set<String>
    let open: (CollectionRow) -> Void
    /// Opens the sheet of the area a section stands for; a section that is no area is not offered.
    let edit: (CollectionSection) -> Void
    let send: (CollectionAction) -> Void

    // MARK: - Body
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.large) {
                ForEach(sections) { section in
                    sectionView(section)
                }
                if hasMore {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .onAppear { send(.loadMore) }
                        .accessibilityIdentifier(CollectionsIdentifiers.loadMore)
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
        }
        .background(Theme.Colors.groupedBackground)
    }
}

// MARK: - Subviews
private extension CollectionSectionedListView {

    func sectionView(_ section: CollectionSection) -> some View {
        let isExpanded = !collapsed.contains(section.id)
        return VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            CollectionSectionHeading(
                section: section,
                format: appearance.format,
                isExpanded: isExpanded,
                edit: section.kind == .option ? { edit(section) } : nil
            ) {
                withAnimation { collapsed.formSymmetricDifference([section.id]) }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            if isExpanded, !section.rows.isEmpty {
                card(section)
            }
        }
        .contentShape(Rectangle())
        .sectionDropDestination(section, send: send)
    }

    func card(_ section: CollectionSection) -> some View {
        VStack(spacing: 0) {
            ForEach(section.rows) { row in
                if row.id != section.rows.first?.id {
                    Divider().padding(.leading, Theme.Spacing.medium)
                }
                CollectionRowView(row: row, appearance: appearance, showsStatus: true) { open(row) }
                    .buttonStyle(.plain)
                    .padding(.horizontal, Theme.Spacing.medium)
                    .frame(minHeight: Theme.Layout.rowHeight)
                    .background(Theme.Colors.card)
                    .sectionDraggable(row, in: section)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }
}
