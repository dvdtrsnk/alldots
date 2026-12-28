import Foundation

/// Navigation the Journal feature requests. The app implements it on its own navigation stacks.
@MainActor
public protocol JournalRouting: AnyObject {

    // MARK: - Event
    /// Opens the details of an event of the day; `id` is the event's item id or an occurrence id of a series. Without
    /// `spaceId` the event is the person's own.
    func showEvent(id: String, spaceId: String?)

    // MARK: - Inbox
    /// Opens the Inbox, where the day's captured items are processed.
    func showInbox()

    /// Opens the item `itemId` of the database `databaseKey`, which the processing of an Inbox item made, the way the
    /// app opens items of that database.
    func showItem(itemId: String, databaseKey: String?, spaceId: String?)

    // MARK: - Subpage
    /// Opens a subpage of the diary on its own screen; `title` is the caption of the link that was tapped.
    func showPage(itemId: String, title: String)
}

// MARK: - Preview router
@MainActor
final class PreviewJournalRouter: JournalRouting {

    // MARK: - Methods
    func showEvent(id: String, spaceId: String?) {}

    func showInbox() {}

    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {}

    func showPage(itemId: String, title: String) {}
}
