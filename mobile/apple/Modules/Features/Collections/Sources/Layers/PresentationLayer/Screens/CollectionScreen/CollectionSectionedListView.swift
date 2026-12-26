import CoreKit
import DesignSystem
import SwiftUI

/// The list of a collection sectioned by its declared property, whose rows move between the sections by drag and drop.
/// A system list keeps a drag among its own rows to itself and takes the drop only in the section it started from, so
/// the sections are cards on a scroll view as a grouped list draws them, and each section takes the rows dropped on
/// it, its heading included.
///
/// On the all-projects list a section draws its projects nested (`CollectionSection.tree`): each indented under the
/// project it lies under, with a chevron that opens and closes the projects below it. A project is put under another
/// by dragging it onto that project's row, and out of its parent by dropping it on a section, or on the zone below the
/// sections that shows once a project lies under another; "Move under..." in a row's menu does the same without a
/// drag.
struct CollectionSectionedListView: View {

    // MARK: - Dependencies
    let sections: [CollectionSection]
    let appearance: CollectionAppearance
    let hasMore: Bool
    let unavailableProjects: [String]
    @Binding var collapsed: Set<String>
    let open: (CollectionRow) -> Void
    /// Opens the sheet of the area a section stands for; a section that is no area is not offered.
    let edit: (CollectionSection) -> Void
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var dragged = DraggedProject()
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.large) {
                ForEach(sections) { section in
                    sectionView(section)
                }
                if hasMore {
                    Color.clear.frame(height: 1)
                        .frame(maxWidth: .infinity)
                        .onAppear { send(.loadMore) }
                        .accessibilityIdentifier(CollectionsIdentifiers.loadMore)
                }
                if !unavailableProjects.isEmpty {
                    UnavailableProjectsRow(names: unavailableProjects)
                        .padding(.horizontal, Theme.Spacing.medium)
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
        }
        .background(Theme.Colors.groupedBackground)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if sections.hasNestedProjects && controls.canEdit {
                ProjectTopLevelZone(sections: sections, dragged: dragged, send: dropped)
            }
        }
    }
}

// MARK: - Actions
private extension CollectionSectionedListView {

    /// A drop is over, so the project dragged is no longer known to be the one being dragged.
    func dropped(_ action: CollectionAction) {
        dragged.projectId = nil
        send(action)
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
                edit: section.kind == .option && controls.canEdit ? { edit(section) } : nil
            ) {
                withAnimation { collapsed.formSymmetricDifference([section.id]) }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            if isExpanded, !section.rows.isEmpty {
                card(section)
            }
        }
        .contentShape(Rectangle())
        .sectionDropDestination(section, isEnabled: controls.canEdit, send: dropped)
    }

    @ViewBuilder
    func card(_ section: CollectionSection) -> some View {
        if section.tree.isEmpty {
            flatCard(section)
        } else {
            nestedCard(section)
        }
    }

    func flatCard(_ section: CollectionSection) -> some View {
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
                    .sectionDraggable(row, in: section, isEnabled: controls.controls(of: row).canEdit)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
    }

    /// The projects of `section` nested, each row a project of its own that also takes the drop of another project.
    func nestedCard(_ section: CollectionSection) -> some View {
        let hasDisclosures = section.tree.hasDisclosures
        return VStack(spacing: 0) {
            ForEach(section.tree) { row in
                if row.id != section.tree.first?.id {
                    Divider().padding(.leading, Theme.Spacing.medium)
                }
                ProjectTreeRowView(
                    row: row,
                    section: section,
                    shown: section.tree,
                    appearance: appearance,
                    hasDisclosures: hasDisclosures,
                    dragged: dragged,
                    open: open,
                    send: send,
                    drop: dropped
                )
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .animation(.default, value: section.tree.map(\.id))
    }
}

// MARK: - Preview
#Preview {
    func nested(
        _ id: String,
        _ title: String,
        depth: Int,
        children: Int = 0,
        dimmed: Bool = false,
        hasParent: Bool = false
    ) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(id: id, title: title, group: nil, date: nil, subtitle: [], fileType: nil),
            depth: depth,
            childCount: children,
            expanded: children > 0,
            dimmed: dimmed,
            hasParent: hasParent
        )
    }
    let rows = [
        nested("a", "Parent project", depth: 0, children: 2),
        nested("b", "Child project", depth: 1, children: 1, hasParent: true),
        nested("c", "Grandchild project", depth: 2, hasParent: true),
        nested("d", "Other child project", depth: 1, dimmed: true, hasParent: true)
    ]
    return NavigationStack {
        CollectionSectionedListView(
            sections: [
                CollectionSection(
                    kind: .option, key: "client", label: "Client", color: "#AF52DE", rows: rows.map(\.row), tree: rows
                ),
                CollectionSection(kind: .unsorted, key: "", label: "", color: nil, rows: [], tree: [])
            ],
            appearance: CollectionAppearance(databaseKey: "projects", color: "#AF52DE"),
            hasMore: false,
            unavailableProjects: [],
            collapsed: .constant([]),
            open: { _ in },
            edit: { _ in },
            send: { _ in }
        )
        .navigationTitle("Projects")
    }
}
