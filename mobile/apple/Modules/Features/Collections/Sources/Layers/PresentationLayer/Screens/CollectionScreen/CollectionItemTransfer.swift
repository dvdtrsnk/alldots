import CoreKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// A row of a collection as a drag carries it: within Alldots by its id and the key of the section it was dragged from,
/// so that a drop on another section moves it there, or, for a project of the all-projects list, a drop on another
/// project puts it under it; to other apps as its title in plain text.
struct CollectionItemTransfer: Codable, Equatable, Transferable {

    // MARK: - Constants
    /// The type of the drag's own representation, declared by the app; read only by Alldots.
    static let typeIdentifier = "cz.alldots.collection-item"
    static let contentType = UTType(exportedAs: typeIdentifier)

    // MARK: - Properties
    let id: String
    let title: String
    /// The key of the section the row was dragged from; empty for the unsorted section.
    let section: String
    /// Whether the row is a project that lies under another project. Dropped on a section it leaves that project, so a
    /// drop on the very section it was dragged from asks for something too. A var so that the memberwise initializer
    /// can leave it out for a row that is no project.
    var hasParent: Bool = false
    /// Whether a drop on a project or on the top level may give the row another parent.
    var takesNewParent: Bool = true
    /// Whether a drop on a section writes something for the row.
    var takesNewSection: Bool = true

    // MARK: - Transferable
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: contentType)
        ProxyRepresentation(exporting: \.title)
    }
}

// MARK: - Moves
extension CollectionItemTransfer {

    init(_ row: CollectionRow, in section: CollectionSection) {
        self.init(
            id: row.id,
            title: row.title,
            section: section.key,
            takesNewParent: row.takesNewParent,
            takesNewSection: row.takesNewSection
        )
    }

    /// What dropping `items` on `section` asks for: a move of each item that came from another section, and of each
    /// project that lies under another one, which leaves it whichever section it came from.
    static func moves(_ items: [CollectionItemTransfer], to section: CollectionSection) -> [CollectionAction] {
        items
            .filter { $0.takesNewSection && ($0.section != section.key || $0.hasParent) }
            .map { .moveToSection(itemId: $0.id, fromSection: $0.section, toSection: section.key) }
    }
}

// MARK: - Lifting
extension CollectionRow {

    /// Whether a drag of this row of the project tree can ask for something: a new parent or another section.
    var isLiftable: Bool { takesNewParent || takesNewSection }
}

// MARK: - Projects in sections
extension CollectionItemTransfer {

    /// A project of the all-projects list as its `section` draws it, which also carries whether it lies under another.
    init(_ project: ProjectTreeRow, in section: CollectionSection) {
        self.init(project.row, in: section)
        hasParent = project.hasParent
    }

    /// The drag of `project`, reported to `began` as the system reads what it carries, which is when the drag is
    /// lifted: the list learns which project is over a row before a drop can be read.
    static func lifted(
        _ project: ProjectTreeRow,
        in section: CollectionSection,
        began: () -> Void
    ) -> CollectionItemTransfer {
        began()
        return CollectionItemTransfer(project, in: section)
    }

    /// What dropping `items` on the project `parentId` asks for: each project put under it.
    static func moves(_ items: [CollectionItemTransfer], under parentId: String) -> [CollectionAction] {
        items.filter(\.takesNewParent).map { .tree(.move(projectId: $0.id, parentId: parentId)) }
    }

    /// What dropping `items` on the top level asks for: each project's parent cleared.
    static func movesToTopLevel(_ items: [CollectionItemTransfer]) -> [CollectionAction] {
        items.filter(\.takesNewParent).map { .tree(.clearParent(projectId: $0.id)) }
    }
}
