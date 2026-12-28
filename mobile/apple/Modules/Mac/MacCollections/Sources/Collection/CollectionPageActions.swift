import CoreKit
import MacKit

/// What the layouts of a collection ask of its page.
@MainActor
struct CollectionPageActions {

    /// The tenant of the page.
    var spaceId: String? = nil

    let send: (CollectionAction) -> Void
    /// Opens an item where the modifier keys say, or in the given place.
    let open: (CollectionRow, MacDisposition?) -> Void
    /// Space: looks at a file, or at any other item beside the page.
    let look: (CollectionRow) -> Void
    /// Shows the file of a property in Quick Look.
    let preview: (_ itemId: String, _ propertyKey: String) -> Void
    /// Saves one edit on every item given; the third names the item the edit was made on.
    let edit: (ItemAction.Edit, [String], String?) -> Void
    /// Asks before the items go to the trash.
    let delete: (_ ids: [String], _ title: String) -> Void
    let create: (String, CreationPlace) -> Void
    /// The name of an item that was refused, for the field it was typed in; empty when there is none.
    let refusedTitle: (CreationPlace) -> String

    // MARK: - Creation
    /// Where the name of a new item was typed: in the panel of the page, in the last row, or for a section, whose
    /// `choice` the item then gets; nil for the section of the items without one.
    enum CreationPlace: Equatable {

        case page, row
        case section(id: String, choice: String?)
    }

    // MARK: - Methods
    func edit(_ edit: ItemAction.Edit, of ids: [String], on edited: String? = nil) { self.edit(edit, ids, edited) }
}
