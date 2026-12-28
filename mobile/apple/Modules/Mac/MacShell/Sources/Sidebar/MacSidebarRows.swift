import CoreKit
import MacKit

/// A row of the sidebar that leads to a page of its own.
struct MacSidebarItem: Identifiable, Equatable {

    // MARK: - Badge
    enum Badge: Equatable {

        /// Something that waits for the person, on a red pill.
        case waiting(Int)
        case count(Int)
        /// How many of the things of today are done.
        case progress(done: Int, total: Int)
    }

    // MARK: - Properties
    let id: String
    let title: String
    let icon: MacPageIcon
    let destination: MacDestination
    var badge: Badge?

    // MARK: - Init
    init(
        _ id: String,
        _ destination: MacDestination,
        title: String? = nil,
        icon: MacPageIcon? = nil,
        badge: Badge? = nil
    ) {
        self.id = id
        self.destination = destination
        self.title = title ?? destination.kindTitle
        self.icon = icon ?? destination.kindIcon
        self.badge = badge
    }
}

// MARK: - Rows
extension MacSidebarItem {

    /// The areas of the app; the rows of an app module show under the conditions of the iPhone app's overview. Until
    /// the overview is read the rows without a condition show. `requests` of Semp wait for a decision.
    static func areas(_ content: OverviewContent?, requests: Int = 0) -> [MacSidebarItem] {
        let content = content ?? OverviewContent()
        var rows = [
            MacSidebarItem("semp", .semp(), badge: requests > 0 ? .waiting(requests) : nil),
            MacSidebarItem(
                "inbox", .inbox, badge: content.inboxPending > 0 ? .waiting(content.inboxPending) : nil
            ),
            MacSidebarItem("journal", .journal()),
            MacSidebarItem("calendar", .calendar()),
            MacSidebarItem("mail", .mail(), badge: content.mailUnread > 0 ? .count(content.mailUnread) : nil),
            MacSidebarItem("tasks", .tasks())
        ]
        if content.habitsEnabled, content.habitCount > 0 {
            let progress = Badge.progress(done: content.habitsDoneToday, total: content.habitsScheduledToday)
            rows.append(MacSidebarItem("habits", .habits, badge: content.habitsScheduledToday > 0 ? progress : nil))
        }
        if content.transcriptsEnabled { rows.append(MacSidebarItem("recordings", .recordings)) }
        if content.financeEnabled { rows.append(MacSidebarItem("finance", .pending(.finance))) }
        if content.appBlockingEnabled {
            rows.append(MacSidebarItem(
                "appBlocking", .settings(.appBlocking),
                title: String(localized: "sidebar.appBlocking", bundle: .module),
                icon: MacPageIcon(symbol: "hand.raised.fill", hex: "#AF52DE")
            ))
        }
        return rows
    }

    static func collections(_ content: OverviewContent?) -> [MacSidebarItem] {
        (content?.collections ?? []).map { collection in
            MacSidebarItem(
                "collection.\(collection.ownerModuleId)",
                .collection(.whole(
                    databaseKey: nil, databaseId: collection.databaseId, ownerModuleId: collection.ownerModuleId
                )),
                title: collection.name,
                icon: .collection(collection)
            )
        }
    }
}

// MARK: - Highlight
extension MacDestination {

    /// Whether a page is the place the row of this destination leads to, however the page was reached and wherever in
    /// it the person is.
    func isPlace(of page: MacDestination) -> Bool {
        switch (self, page) {
        case (.journal, .journal), (.calendar, .calendar), (.calendar, .invitations), (.semp, .semp): true
        case (.mail, .mail(let start, _)): start.projectId == nil
        case (.tasks, .tasks(let start)): start.projectId == nil
        case (.collection(.whole(let key, let id, _), let space),
              .collection(.whole(let pageKey, let pageId, _), let pageSpace)):
            space == pageSpace && ((id != nil && id == pageId) || (key != nil && key == pageKey))
        default: self == page
        }
    }
}
