import Foundation

// MARK: - Items of any database
extension NavigationContext {

    /// Opens the item `itemId` of the database `databaseKey` from the stack of `tab` the way the design opens items of
    /// that database: a task in its Podrobnosti sheet, an event in its sheet on its page, a project, a person and an
    /// item of a database the caller does not know as a page pushed onto the stack, and the items of the other
    /// databases (companies, files, books, films, recipes, health records) in a sheet over it. `space` is the shared
    /// space the item belongs to, nil for the person's own.
    func showItem(itemId: String, databaseKey: String?, from tab: AppTab, space: String? = nil) {
        switch databaseKey {
        case "tasks":
            showDetails(kind: .task, id: itemId, from: tab, space: space)
        case "events":
            showDetails(kind: .event, id: itemId, from: tab, opening: .page, space: space)
        case "threads":
            showThread(itemId: itemId, from: tab, space: space)
        case nil, "projects", "people", "journal":
            push(.collectionItem(itemId: itemId, databaseKey: databaseKey, tab: tab, space: space), in: tab)
        default:
            presentSheet(.itemSheet(itemId: itemId, databaseKey: databaseKey, tab: tab, space: space), from: tab)
        }
    }

    /// A conversation of a shared project opens as one; a Threads item of one's own opens in its item sheet.
    private func showThread(itemId: String, from tab: AppTab, space: String?) {
        if let space {
            push(.projectMailThread(threadId: itemId, tab: tab, space: space), in: tab)
        } else {
            presentSheet(.itemSheet(itemId: itemId, databaseKey: "threads", tab: tab), from: tab)
        }
    }
}
