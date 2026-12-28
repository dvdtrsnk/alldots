import CoreKit
import DesignSystem
import SwiftUI

/// One project of a section of the all-projects list: a chevron that opens the projects under it, then the project as
/// every list draws it, indented by its depth in the section. A project that does not match what the list is narrowed
/// by and is shown for the ones under it is dimmed. The project can be dragged, takes the drop of another project, and
/// offers "Move under..." in its menu, and "Top level" while it lies under another project.
struct ProjectTreeRowView: View {

    // MARK: - Dependencies
    let row: ProjectTreeRow
    let section: CollectionSection
    /// The rows of `section`, which tell what lies below the dragged project here.
    let shown: [ProjectTreeRow]
    let appearance: CollectionAppearance
    /// Whether the section has a project with projects under it, which is when its rows keep the space of a chevron so
    /// that their titles line up. A section without any draws its rows as a flat list does.
    let hasDisclosures: Bool
    let dragged: DraggedProject
    let open: (CollectionRow) -> Void
    let send: (CollectionAction) -> Void
    /// Where a drop on this row sends what it asks for.
    let drop: (CollectionAction) -> Void

    // MARK: - State
    @State private var isTargeted = false
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Constants
    /// How far each level of the tree moves a row to the right.
    private static let indent: CGFloat = 16
    private static let disclosureSize: CGFloat = 28

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            disclosure
            CollectionRowView(row: row.row, appearance: appearance, showsStatus: true) { open(row.row) }
                .buttonStyle(.plain)
                .projectDraggable(
                    row,
                    in: section,
                    isEnabled: row.row.isLiftable,
                    ended: { dragged.forget() },
                    began: { dragged.lift(row) }
                )
                .contextMenu { moveActions }
                .accessibilityActions { moveActions }
                .accessibilityValue(Text(level))
                .accessibilityHint(row.dimmed ? Text("collection.tree.context", bundle: .module) : Text(verbatim: ""))
        }
        .opacity(row.dimmed ? Theme.Opacity.dimmed : 1)
        .padding(.leading, Self.indent * CGFloat(row.depth))
        .padding(.horizontal, Theme.Spacing.medium)
        .frame(minHeight: Theme.Layout.rowHeight)
        .background { highlight }
        .projectDropDestination(
            isTargeted: $isTargeted,
            isEnabled: controls.controls(of: row.row).canEdit,
            accepts: { dragged.mayLand(onto: row.id, in: shown) },
            moves: { CollectionItemTransfer.moves($0, under: row.id) },
            send: drop
        )
    }
}

// MARK: - Subviews
private extension ProjectTreeRowView {

    /// The chevron of a project with projects under it; a project without keeps the space while another project of the
    /// section has a chevron, so titles line up. A dimmed project stays open, so its chevron does nothing.
    @ViewBuilder var disclosure: some View {
        if row.childCount > 0 {
            Button { send(.tree(.toggleExpanded(projectId: row.id))) } label: {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .rotationEffect(.degrees(row.expanded ? 90 : 0))
                    .frame(width: Self.disclosureSize, height: Self.disclosureSize)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(row.dimmed)
            .accessibilityLabel(
                Text(row.expanded ? "collection.tree.collapse" : "collection.tree.expand", bundle: .module)
            )
            .accessibilityIdentifier(CollectionsIdentifiers.treeTogglePrefix + row.id)
        } else if hasDisclosures {
            Color.clear.frame(width: Self.disclosureSize, height: Self.disclosureSize)
        }
    }

    var highlight: some View {
        ZStack {
            Theme.Colors.card
            if isTargeted { Theme.Colors.accent.opacity(Theme.Opacity.selectedFill) }
        }
    }

    /// The row's menu and, for VoiceOver, its custom actions: the way to move a project without dragging it.
    @ViewBuilder var moveActions: some View {
        if row.row.takesNewParent { moveButtons }
    }

    @ViewBuilder var moveButtons: some View {
        Button { send(.tree(.openMovePicker(projectId: row.id))) } label: {
            Label {
                Text("collection.tree.moveUnder", bundle: .module)
            } icon: {
                Image(systemName: "folder.badge.plus")
            }
        }
        .accessibilityIdentifier(CollectionsIdentifiers.treeMoveUnderPrefix + row.id)
        if row.hasParent {
            Button { send(.tree(.clearParent(projectId: row.id))) } label: {
                Label {
                    Text("collection.tree.topLevel", bundle: .module)
                } icon: {
                    Image(systemName: "arrow.up.to.line")
                }
            }
            .accessibilityIdentifier(CollectionsIdentifiers.treeTopLevelActionPrefix + row.id)
        }
    }

    var level: String {
        String(format: String(localized: "collection.tree.level", bundle: .module), locale: .current, row.depth + 1)
    }
}

// MARK: - Layout
extension [ProjectTreeRow] {

    /// Whether some row of these has projects under it, which is when each row keeps the space of a chevron so that
    /// the titles line up. Rows with none, the section of a user who has put no project under another, are drawn as a
    /// flat list is, with nothing before the title.
    var hasDisclosures: Bool {
        contains { $0.childCount > 0 }
    }
}
