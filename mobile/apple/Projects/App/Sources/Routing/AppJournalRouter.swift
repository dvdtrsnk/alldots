import JournalFeature

/// Routes of the Journal feature, on the Journal tab's stack: an event of the day opens in its sheet on its page, a
/// subpage of the diary is pushed, the Inbox opens, and what an Inbox item's processing made opens the way the app
/// opens items of its database.
@MainActor
final class AppJournalRouter {

    // MARK: - Dependencies
    private let context: NavigationContext

    // MARK: - Init
    init(context: NavigationContext) {
        self.context = context
    }
}

// MARK: - Protocol conformance
extension AppJournalRouter: JournalRouting {

    func showEvent(id: String) {
        context.showDetails(kind: .event, id: id, from: .journal, opening: .page)
    }

    func showInbox() {
        context.showInbox(in: .journal)
    }

    func showItem(itemId: String, databaseKey: String?) {
        context.showItem(itemId: itemId, databaseKey: databaseKey, from: .journal)
    }

    func showPage(itemId: String, title: String) {
        context.push(
            .notes(itemId: itemId, tab: .journal, trail: [String(localized: "tab.journal")], focusTitle: false),
            in: .journal
        )
    }
}
