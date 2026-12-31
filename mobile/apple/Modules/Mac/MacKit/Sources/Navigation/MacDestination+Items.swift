// MARK: - Items of any database
extension MacDestination {

    /// The page of the item `id` of the database `databaseKey`: a task's and an event's details, any other item's
    /// page.
    public static func item(id: String, databaseKey: String?, spaceId: String? = nil) -> MacDestination {
        switch databaseKey {
        case "tasks": .item(kind: .task, id: id, spaceId: spaceId)
        case "events": .item(kind: .event, id: id, spaceId: spaceId)
        default: .collectionItem(id: id, databaseKey: databaseKey, spaceId: spaceId)
        }
    }

    /// The item whose page this is, nil for a page of no single item.
    public var itemId: String? {
        switch self {
        case .item(_, let id, _), .collectionItem(let id, _, _), .note(let id, _, _, _): id
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .meeting, .habit, .collection, .mail,
             .mailThread, .mailCompose, .projectMailSignals, .projectMail, .semp, .projectAgent, .habits, .sleep,
             .recordings, .transcript, .trash, .settings, .pending: nil
        }
    }

    /// The project `id`.
    public static func project(id: String, spaceId: String? = nil) -> MacDestination {
        .collectionItem(id: id, databaseKey: "projects", spaceId: spaceId)
    }

    /// Every project, as the tree.
    public static let allProjects = MacDestination.collection(.whole(databaseKey: "projects", databaseId: nil))
}

// MARK: - Presentation
extension MacDestination {

    /// How a plain click on a link to this page opens it: details that the iPhone shows in a sheet over the page they
    /// belong to (a task, an event, a habit, a company, a file, a book) open in the peek, everything else in the
    /// current tab.
    public var naturalDisposition: MacDisposition {
        switch self {
        case .item, .habit: .peek
        case .collectionItem(_, let databaseKey, _): Self.pageDatabases.contains(databaseKey) ? .current : .peek
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .meeting, .collection, .note, .mail,
             .mailThread, .mailCompose, .projectMailSignals, .projectMail, .semp, .projectAgent, .habits,
             .sleep, .recordings, .transcript, .trash, .settings, .pending: .current
        }
    }

    /// The databases whose items are pages of their own, and the item of a database the caller does not know.
    private static let pageDatabases: Set<String?> = [nil, "projects", "people", "journal"]
}
