import TasksFeature

/// Routes of the Podrobnosti sheet presented over the stack of one tab: an attendee's person closes the sheet, also an
/// event sheet whose page's stack covers the tab, and opens on the tab's own stack.
@MainActor
final class AppItemDetailsRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab) {
        self.context = context
        self.tab = tab
    }
}

// MARK: - Protocol conformance
extension AppItemDetailsRouter: ItemDetailsRouting {

    func showPerson(personId: String) {
        context.leaveSheets(in: tab)
        context.showItem(itemId: personId, databaseKey: "people", from: tab)
    }
}
