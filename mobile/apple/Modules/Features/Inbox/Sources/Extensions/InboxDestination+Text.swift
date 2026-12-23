import CoreKit
import Foundation

// MARK: - Destination
extension InboxSpaceTarget {

    /// What going into the space means for its members.
    var sharedText: String {
        String(format: String(localized: "inbox.destination.shared", bundle: .module), locale: .current, spaceName)
    }
}

// MARK: - Shared values
extension InboxSharedItem {

    /// The item by its name and its database.
    var title: String {
        let shown = name ?? String(localized: "inbox.undo.unnamed", bundle: .module)
        return [shown, database].compactMap { $0 }.joined(separator: " · ")
    }
}

// MARK: - Omitted values
extension InboxDestination {

    /// Which values of the card stay behind, by their labels; nil when every value goes along.
    var omittedText: String? {
        let others = omitsUnnamed ? [String(localized: "inbox.destination.omitted.others", bundle: .module)] : []
        let names = omitted + others
        guard !names.isEmpty else { return nil }
        return String(
            format: String(localized: "inbox.destination.omitted", bundle: .module),
            locale: .current,
            names.formatted(.list(type: .and))
        )
    }
}

// MARK: - Result
extension InboxResult {

    /// What the notice says of an item created in a space.
    var savedInSpaceText: String {
        guard let spaceName else {
            return String(
                format: String(localized: "inbox.toast.doneInUnnamedSpace", bundle: .module),
                locale: .current,
                label
            )
        }
        return String(
            format: String(localized: "inbox.toast.doneInSpace", bundle: .module),
            locale: .current,
            label,
            spaceName
        )
    }
}

// MARK: - Undo
/// The texts about items of a space that an Undo left there or could not take back.
enum InboxSpaceUndoText {

    /// The names of the items that stay in the space.
    static func kept(_ names: [String]) -> String {
        names.map(named).formatted(.list(type: .and))
    }

    /// Why the Undo was refused: a member changed the item `name`.
    static func changed(_ name: String) -> String {
        String(format: String(localized: "inbox.undo.changed", bundle: .module), locale: .current, named(name))
    }

    private static func named(_ name: String) -> String {
        name.isEmpty ? String(localized: "inbox.undo.unnamed", bundle: .module) : name
    }
}

// MARK: - Refusals
extension InboxSpaceRefusal {

    /// The localized text that says why the server refused to confirm the card into the space.
    var message: String {
        switch self {
        case .notFound: String(localized: "inbox.destination.refusal.notFound", bundle: .module)
        case .notOwner: String(localized: "inbox.destination.refusal.notOwner", bundle: .module)
        case .projectUnavailable: String(localized: "inbox.destination.refusal.projectUnavailable", bundle: .module)
        case .moduleOff: String(localized: "inbox.destination.refusal.moduleOff", bundle: .module)
        case .notForSpace: String(localized: "inbox.destination.refusal.notForSpace", bundle: .module)
        case .projectHasCompany: String(localized: "inbox.destination.refusal.projectHasCompany", bundle: .module)
        case .cardChanged: String(localized: "inbox.destination.refusal.cardChanged", bundle: .module)
        }
    }
}
