import CoreKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// A row of a sectioned collection as a drag carries it: within Alldots by its id and the key of the section it was
/// dragged from, so that a drop on another section moves it there; to other apps as its title in plain text.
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

    // MARK: - Transferable
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: contentType)
        ProxyRepresentation(exporting: \.title)
    }
}

// MARK: - Moves
extension CollectionItemTransfer {

    init(_ row: CollectionRow, in section: CollectionSection) {
        self.init(id: row.id, title: row.title, section: section.key)
    }

    /// What dropping `items` on `section` asks for: a move of each item that came from another section.
    static func moves(_ items: [CollectionItemTransfer], to section: CollectionSection) -> [CollectionAction] {
        items
            .filter { $0.section != section.key }
            .map { .moveToSection(itemId: $0.id, fromSection: $0.section, toSection: section.key) }
    }
}
