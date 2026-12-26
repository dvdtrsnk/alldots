import CoreKit
import DesignSystem
import SwiftUI

// MARK: - View
extension View {

    /// Lets a project of a section be dragged onto another project, another section or the top level; the drag shows
    /// the row as it is drawn, on the card behind it, which is behind the whole row and not behind this view. `began`
    /// is told when the drag lifts, `ended` once it is over, whether it was dropped or cancelled.
    @ViewBuilder
    func projectDraggable(
        _ project: ProjectTreeRow,
        in section: CollectionSection,
        isEnabled: Bool = true,
        ended: @escaping () -> Void = {},
        began: @escaping () -> Void
    ) -> some View {
        if isEnabled {
            draggable(CollectionItemTransfer.lifted(project, in: section, began: began)) {
                self.padding(.horizontal, Theme.Spacing.medium)
                    .frame(minHeight: Theme.Layout.rowHeight)
                    .background(Theme.Colors.card)
            }
            .onDragSessionUpdated { session in
                if case .ended = session.phase { ended() }
            }
        } else {
            self
        }
    }

    /// Takes the projects dropped on this view, and tells through `isTargeted` while a drag the view accepts is over
    /// it. `accepts` says whether the project being dragged may land here, which decides whether the view takes the
    /// drop and lights up, and `moves` what the dropped projects ask for. A view the dragged project may not land on
    /// still answers the drag, with no drop (`ProjectDropAnswer`), so that the drag is not left to the section around
    /// it.
    @ViewBuilder
    func projectDropDestination(
        isTargeted: Binding<Bool>,
        isEnabled: Bool = true,
        accepts: @escaping () -> Bool,
        moves: @escaping ([CollectionItemTransfer]) -> [CollectionAction],
        send: @escaping (CollectionAction) -> Void
    ) -> some View {
        if isEnabled {
            modifier(ProjectDrop(isTargeted: isTargeted, accepts: accepts, moves: moves, send: send))
        } else {
            self
        }
    }
}

/// The project whose drag was lifted last. What a drag carries can be read only at its drop, so the rows learn from
/// here which project is over them while it still is. A plain object, because nothing is drawn from it.
@MainActor
final class DraggedProject {

    // MARK: - Properties
    private(set) var projectId: String?
    /// Whether the dragged project may get another parent; `true` for a drag that is not known.
    private var takesNewParent = true

    // MARK: - Methods
    func lift(_ project: ProjectTreeRow) {
        projectId = project.id
        takesNewParent = project.row.takesNewParent
    }

    func forget() {
        projectId = nil
        takesNewParent = true
    }

    /// Whether the dragged project may be put under the row `targetId` of `rows`.
    func mayLand(onto targetId: String, in rows: [ProjectTreeRow]) -> Bool {
        takesNewParent && rows.accepts(dragged: projectId, onto: targetId)
    }

    /// Whether the dragged project may be taken out of its parent by the top level of `sections`.
    func mayLandOnTopLevel(of sections: [CollectionSection]) -> Bool {
        takesNewParent && sections.acceptsTopLevel(dragged: projectId)
    }
}

/// A view that takes the projects of the all-projects list dropped on it.
private struct ProjectDrop: ViewModifier {

    // MARK: - Dependencies
    @Binding var isTargeted: Bool
    let accepts: () -> Bool
    let moves: ([CollectionItemTransfer]) -> [CollectionAction]
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var drop: CollectionDropProviders?
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            // A drag that ends while the app is not in front (sent home mid-drag) never exits the view, so the
            // highlight is dropped whenever the app leaves the foreground.
            .onChange(of: scenePhase) { _, phase in
                if phase != .active { isTargeted = false }
            }
            .onDrop(
                of: [CollectionItemTransfer.contentType],
                delegate: ProjectDropDelegate(isTargeted: $isTargeted, drop: $drop, accepts: accepts)
            )
            // Reading the dropped projects runs as the view's task, so it is cancelled when the view goes away and a
            // project read after that moves nothing.
            .task(id: drop) {
                guard let drop else { return }
                for provider in drop.providers {
                    let item = await CollectionItemTransfer.item(of: provider)
                    guard !Task.isCancelled else { return }
                    guard let item else { continue }
                    moves([item]).forEach(send)
                }
            }
    }
}

/// What a row or zone of the project tree answers to a drag of a project, decided from whether the dragged project may
/// land there. The three answers are kept apart from the delegate so that each outcome can be tested, because a drop
/// delegate cannot be built outside a drag.
enum ProjectDropAnswer {

    // MARK: - Answers
    /// What the view proposes while a drag is over it: a move, not a copy, so the system draws no plus badge on the
    /// dragged row, and only where the dragged project may land. Elsewhere it is `.forbidden`, which is an answer: the
    /// view takes the drag and performs no drop, instead of standing aside.
    static func proposal(accepts: Bool) -> DropProposal {
        DropProposal(operation: accepts ? .move : .forbidden)
    }

    /// Whether the view lights up for the drag that entered it.
    static func highlights(accepts: Bool) -> Bool {
        accepts
    }

    /// Whether a drop on the view is performed: only where the dragged project may land and the drop carries a project.
    static func performs(accepts: Bool, hasProviders: Bool) -> Bool {
        accepts && hasProviders
    }
}

/// Answers every drag of a project all the same, through `ProjectDropAnswer`, so that a view the dragged project may
/// not land on neither lights up nor takes the drop. It does not stand aside: validating every drag of a project is
/// meant to keep a row from handing the drag to the section around it, where a project dropped on itself would leave
/// its parent as a drop on a section does. That nested drops are resolved so has not been seen on a running app: it
/// rests on the system choosing the innermost destination that validates the drag.
private struct ProjectDropDelegate: DropDelegate {

    // MARK: - Dependencies
    @Binding var isTargeted: Bool
    @Binding var drop: CollectionDropProviders?
    let accepts: () -> Bool

    // MARK: - DropDelegate
    func validateDrop(info: DropInfo) -> Bool {
        info.hasItemsConforming(to: [CollectionItemTransfer.contentType])
    }

    func dropEntered(info: DropInfo) {
        isTargeted = ProjectDropAnswer.highlights(accepts: accepts())
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        ProjectDropAnswer.proposal(accepts: accepts())
    }

    func dropExited(info: DropInfo) {
        isTargeted = false
    }

    func performDrop(info: DropInfo) -> Bool {
        isTargeted = false
        let providers = info.itemProviders(for: [CollectionItemTransfer.contentType])
        guard ProjectDropAnswer.performs(accepts: accepts(), hasProviders: !providers.isEmpty) else { return false }
        drop = CollectionDropProviders(providers: providers)
        return true
    }
}
