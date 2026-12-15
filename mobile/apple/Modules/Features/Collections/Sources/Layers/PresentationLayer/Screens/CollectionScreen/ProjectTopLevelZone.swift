import CoreKit
import DesignSystem
import SwiftUI

/// The zone below the sections of the all-projects list that takes a dragged project to the top level, out of its
/// parent, whatever section it is in. It lights up while a project that has a parent is over it.
struct ProjectTopLevelZone: View {

    // MARK: - Dependencies
    let sections: [CollectionSection]
    let dragged: DraggedProject
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var isTargeted = false

    // MARK: - Body
    var body: some View {
        Label { Text("collection.tree.topLevel.zone", bundle: .module) } icon: { Image(systemName: "arrow.up.to.line") }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(isTargeted ? Theme.Colors.accent : Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, minHeight: Theme.Layout.rowHeight)
            .background(
                RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                    .fill(isTargeted ? Theme.Colors.accent.opacity(Theme.Opacity.selectedFill) : Theme.Colors.card)
            )
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
                    .strokeBorder(
                        isTargeted ? Theme.Colors.accent : Theme.Colors.secondaryText.opacity(0.4),
                        style: StrokeStyle(lineWidth: 1.5, dash: [6, 4])
                    )
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .background(Theme.Colors.groupedBackground)
            .projectDropDestination(
                isTargeted: $isTargeted,
                accepts: { sections.acceptsTopLevel(dragged: dragged.projectId) },
                moves: CollectionItemTransfer.movesToTopLevel,
                send: send
            )
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(CollectionsIdentifiers.treeTopLevel)
    }
}
