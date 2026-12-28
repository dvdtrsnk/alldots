import CoreKit
import TasksFeature

/// Routes of the Podrobnosti sheet presented over the stack of one tab: an attendee's person closes the sheet, also an
/// event sheet whose page's stack covers the tab, and opens on the tab's own stack, and so does the sheet of the space
/// event that a personal event became. The sheet of an item of a shared
/// space opens the person in that space.
@MainActor
final class AppItemDetailsRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let space: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppItemDetailsRouter: ItemDetailsRouting {

    func showPerson(personId: String) {
        context.leaveSheets(in: tab)
        context.showItem(itemId: personId, databaseKey: "people", from: tab, space: space)
    }

    func showSharedEvent(spaceId: String, eventId: String) {
        context.leaveSheets(in: tab)
        context.showDetails(kind: .event, id: eventId, from: tab, space: spaceId)
    }

    func itemMoved(kind: ItemKind, sheetId: String, itemId: String, spaceId: String?) {
        // An occurrence of a series is named by the series and its day.
        let series = sheetId.split(separator: "@").first.map(String.init)
        if kind == .event || sheetId == itemId || series == itemId {
            // A whole series moves with an event, and a stored occurrence has an id of its own that the series' id
            // does not match, so an event is recorded under the id its sheet has.
            let moved = kind == .event ? sheetId : itemId
            context.moved.record(
                MovedItem(itemId: moved, from: space, to: spaceId, everything: false)
            )
        } else {
            // The occurrence of a task was stored by the move under an id of its own.
            context.leaveSheets(in: tab)
            context.showDetails(kind: .task, id: itemId, from: tab, space: spaceId)
        }
    }
}
