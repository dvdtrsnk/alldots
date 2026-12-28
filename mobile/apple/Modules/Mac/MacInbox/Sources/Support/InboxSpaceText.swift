import CoreKit
import Foundation

// MARK: - Destination
extension InboxSpaceTarget {

    /// What going into the shared project means for the people in it.
    var sharedText: String { inboxText("inbox.destination.shared", spaceName) }
}

extension InboxSharedItem {

    /// The item by its name and its database.
    var title: String {
        [name ?? inboxText("inbox.undo.unnamed"), database].compactMap { $0 }.joined(separator: " · ")
    }
}

extension InboxDestination {

    /// Which values of the card stay behind, by their labels; nil when every value goes along.
    var omittedText: String? {
        let others = omitsUnnamed ? [inboxText("inbox.destination.omitted.others")] : []
        let names = omitted + others
        guard !names.isEmpty else { return nil }
        return inboxText("inbox.destination.omitted", names.formatted(.list(type: .and)))
    }
}

// MARK: - Refusals
extension InboxSpaceRefusal {

    /// Why the server refused to confirm the card into the shared project.
    var message: String {
        switch self {
        case .notFound: inboxText("inbox.destination.refusal.notFound")
        case .notOwner: inboxText("inbox.destination.refusal.notOwner")
        case .projectUnavailable: inboxText("inbox.destination.refusal.projectUnavailable")
        case .moduleOff: inboxText("inbox.destination.refusal.moduleOff")
        case .notForSpace: inboxText("inbox.destination.refusal.notForSpace")
        case .projectHasCompany: inboxText("inbox.destination.refusal.projectHasCompany")
        case .cardChanged: inboxText("inbox.destination.refusal.cardChanged")
        }
    }
}

// MARK: - Result
extension InboxResult {

    /// What is said of an item that was created in a shared project.
    var savedInSpaceText: String {
        guard let spaceName else { return inboxText("inbox.toast.doneInUnnamedSpace", label) }
        return inboxText("inbox.toast.doneInSpace", label, spaceName)
    }
}

// MARK: - Undo
/// The texts about items of a shared project that taking a decision back left there or could not remove.
enum InboxSpaceUndoText {

    /// The names of the items that stay in the project.
    static func kept(_ names: [String]) -> String { names.map(named).formatted(.list(type: .and)) }

    /// Why the decision could not be taken back: somebody changed the item `name`.
    static func changed(_ name: String) -> String { inboxText("inbox.undo.changed", named(name)) }

    private static func named(_ name: String) -> String {
        name.isEmpty ? inboxText("inbox.undo.unnamed") : name
    }
}

// MARK: - Captured item
extension InboxItemChangeFailure {

    /// Why the change of a captured item was not written: its card goes into a shared project, else the failure.
    var message: String {
        switch refusal {
        case .cardInSpace: inboxText("inbox.item.refusal.cardInSpace")
        case .cardEnteringSpace: inboxText("inbox.item.refusal.cardEnteringSpace")
        case nil: kind.macMessage
        }
    }
}
