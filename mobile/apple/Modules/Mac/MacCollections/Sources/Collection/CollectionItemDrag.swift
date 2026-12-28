import CoreKit
import MacKit
import SwiftUI

/// Rows of a collection on their way: to another section or another project of the same page, to a column of the
/// board, or to Semp; another app takes the title of the first as text.
///
/// It travels as an object for Semp, which reads only `target`: a drop is given no type but the first one of a drag.
/// So a drop here is offered the objects of other pages too, which carry no `items` and are refused.
struct CollectionItemDrag: Codable, Transferable, Sendable {

    // MARK: - Item
    struct Item: Codable, Hashable, Sendable {

        let id: String
        /// The key of the section it was lifted from; empty for the unsorted one.
        let section: String
        /// A project under another one, which a drop on its own section takes out of it.
        let hasParent: Bool
        /// Whether the row goes to another section, and under another parent.
        var takesNewSection = true
        var takesNewParent = true
    }

    // MARK: - Properties
    let items: [Item]
    let target: SempTarget

    // MARK: - Transferable
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .sempTarget)
        ProxyRepresentation(exporting: \.target.title)
    }
}

// MARK: - Moves
extension CollectionItemDrag {

    /// What a drop on the section keyed `key` asks for: a move of each item from another section, and of each project
    /// under another one, which leaves it whichever section it came from. Leaving writes the section too, so a project
    /// that takes no new section does not leave by such a drop.
    func moves(toSection key: String) -> [CollectionAction] {
        items.filter { $0.takesNewSection && ($0.section != key || $0.hasParent && $0.takesNewParent) }
            .map { .moveToSection(itemId: $0.id, fromSection: $0.section, toSection: key) }
    }

    /// What a drop on the project `parentId` asks for.
    func moves(under parentId: String) -> [CollectionAction] {
        items.filter(\.takesNewParent).map { .tree(.move(projectId: $0.id, parentId: parentId)) }
    }

    /// What a drop on the top level asks for.
    var movesToTopLevel: [CollectionAction] {
        items.filter { $0.hasParent && $0.takesNewParent }.map { .tree(.clearParent(projectId: $0.id)) }
    }
}

/// The rows that are being dragged. What a drag carries can be read only at its drop, so the rows learn from here
/// whether the drop on them would mean something while it is still over them.
@MainActor
final class CollectionDragState: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var drag: CollectionItemDrag?

    // MARK: - Methods
    /// Remembers what was lifted until the drag is over.
    func lift(_ drag: CollectionItemDrag) -> CollectionItemDrag {
        Task { @MainActor in self.drag = drag }
        return drag
    }

    /// Forgets the rows once the drag is over, dropped anywhere or cancelled.
    func follow(_ session: DragSession) {
        if case .ended = session.phase { end() }
    }

    func end() { if drag != nil { drag = nil } }

    /// Whether the dragged projects may go under the project `id`: not under themselves, and not under a project
    /// `rows` shows below one of them. The shared ViewModel still refuses what cannot be seen from here.
    func canNest(under id: String, in rows: [TableRow]) -> Bool {
        guard let drag else { return true }
        return !drag.items.contains { Self.subtree(of: $0.id, in: rows).contains(id) }
    }

    static func subtree(of id: String, in rows: [TableRow]) -> Set<String> {
        guard let start = rows.firstIndex(where: { $0.ref.id == id }) else { return [id] }
        let below = rows[(start + 1)...].prefix { $0.depth > rows[start].depth }
        return Set([id] + below.map(\.ref.id))
    }
}
