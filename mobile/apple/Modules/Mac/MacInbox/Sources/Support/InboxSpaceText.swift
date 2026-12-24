import CoreKit
import Foundation

// MARK: - Result
extension InboxResult {

    /// What is said of an item that was created in a space.
    var savedInSpaceText: String {
        guard let spaceName else { return inboxText("inbox.toast.doneInUnnamedSpace", label) }
        return inboxText("inbox.toast.doneInSpace", label, spaceName)
    }
}

// MARK: - Undo
/// The texts about items of a space that taking a decision back left there or could not remove.
enum InboxSpaceUndoText {

    /// The names of the items that stay in the space.
    static func kept(_ names: [String]) -> String { names.map(named).formatted(.list(type: .and)) }

    /// Why the decision could not be taken back: a member changed the item `name`.
    static func changed(_ name: String) -> String { inboxText("inbox.undo.changed", named(name)) }

    private static func named(_ name: String) -> String {
        name.isEmpty ? inboxText("inbox.undo.unnamed") : name
    }
}

// MARK: - Captured item
extension InboxItemChangeFailure {

    /// Why the change of a captured item was not written: over its card in a space, else the text of the failure.
    var message: String {
        switch refusal {
        case .cardInSpace: inboxText("inbox.item.refusal.cardInSpace")
        case .cardEnteringSpace: inboxText("inbox.item.refusal.cardEnteringSpace")
        case nil: kind.macMessage
        }
    }
}
