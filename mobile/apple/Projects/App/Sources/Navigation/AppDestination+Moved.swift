import CoreKit

// MARK: - Moves
extension AppDestination {

    // One exhaustive switch over every destination, so that a new one does not build until it says how it moves.
    // swiftlint:disable cyclomatic_complexity
    /// Where the screen is once `item` is in another tenant; itself when the move does not concern it. The ids of the
    /// databases differ in each tenant, so a collection that moves forgets its database's id.
    func moved(by item: MovedItem) -> AppDestination {
        guard space == item.from else { return self }
        let tenant = item.to
        func concerns(_ id: String?) -> Bool { item.everything || id == item.itemId }
        switch self {
        case .collectionItem(let id, let databaseKey, let tab, _):
            return concerns(id) ? .collectionItem(itemId: id, databaseKey: databaseKey, tab: tab, space: tenant) : self
        case .itemSheet(let id, let databaseKey, let tab, _):
            return concerns(id) ? .itemSheet(itemId: id, databaseKey: databaseKey, tab: tab, space: tenant) : self
        case .notes(let id, let tab, let trail, let focusTitle, _):
            return concerns(id)
                ? .notes(itemId: id, tab: tab, trail: trail, focusTitle: focusTitle, space: tenant)
                : self
        case .transcript(let id, let tab, _):
            return concerns(id) ? .transcript(recordingId: id, tab: tab, space: tenant) : self
        case .sempProjectAgent(let id, let tab, _):
            return concerns(id) ? .sempProjectAgent(projectId: id, tab: tab, space: tenant) : self
        case .details(var target):
            // An occurrence of a series is named by the series and its day.
            guard concerns(target.id) || concerns(target.id.split(separator: "@").first.map(String.init)) else {
                return self
            }
            target.space = tenant
            return .details(target)
        case .tasks(let start, let tab, _):
            return concerns(start.projectId) ? .tasks(start, tab: tab, space: tenant) : self
        case .collection(let target, let tab, _):
            return movedCollection(target, tab: tab, by: item)
        case .recordings(let tab, _):
            return item.everything ? .recordings(tab: tab, space: tenant) : self
        case .space(_, _, let tab):
            return item.everything
                ? .collectionItem(itemId: item.itemId, databaseKey: "projects", tab: tab, space: tenant)
                : self
        case .sempSpaceRun(let runId, let messageId, let tab, _):
            guard item.everything else { return self }
            guard let tenant else { return .sempProjectAgent(projectId: item.itemId, tab: tab, space: nil) }
            return .sempSpaceRun(runId: runId, messageId: messageId, tab: tab, space: tenant)
        case .mailList(let start, let title, let tab):
            return movedMail(start, title: title, tab: tab, by: item)
        case .projectMailSignals(let id, let tab):
            guard item.from == nil, id == item.itemId, let tenant else { return self }
            return .projectMail(projectId: id, tab: tab, space: tenant)
        case .projectMail(let id, let tab, _):
            guard concerns(id) else { return self }
            guard let tenant else { return .mailList(MailListStart(projectId: id), title: nil, tab: tab) }
            return .projectMail(projectId: id, tab: tab, space: tenant)
        case .projectMailThread(let id, let tab, _):
            // A conversation does not say which project holds it: only the move of the whole tenant concerns it.
            guard item.everything else { return self }
            guard let tenant else {
                return .mailList(MailListStart(projectId: item.itemId), title: nil, tab: tab)
            }
            return .projectMailThread(threadId: id, tab: tab, space: tenant)
        case .pending, .profile, .sleepPlan, .sleepNight, .calendars, .invitations, .projectSharing, .newItem,
             .inbox, .mailThread, .mailFolders, .mailCompose, .sempStatus, .appBlockingSettings, .habits,
             .calendarAgenda:
            return self
        }
    }

    // swiftlint:enable cyclomatic_complexity

    /// The destination without the space for the screens that stay the same ones in the other tenant: the tasks of a
    /// project, which are read from every tenant, and the sheet of an event, whose pages are exchanged inside it.
    var screen: AppDestination {
        switch self {
        case .tasks(let start, let tab, _) where start.projectId != nil:
            return .tasks(start, tab: tab)
        case .details(var target) where target.kind == .event:
            target.space = nil
            return .details(target)
        case .collectionItem, .itemSheet, .notes, .transcript, .sempProjectAgent, .details, .tasks, .collection,
             .recordings, .space, .sempSpaceRun, .mailList, .projectMail, .projectMailThread, .projectMailSignals,
             .pending, .profile, .sleepPlan,
             .sleepNight, .calendars, .invitations, .projectSharing, .newItem, .inbox, .mailThread, .mailFolders,
             .mailCompose, .sempStatus, .appBlockingSettings, .habits, .calendarAgenda:
            return self
        }
    }

    private func movedCollection(_ target: CollectionTarget, tab: AppTab, by item: MovedItem) -> AppDestination {
        let names: Bool
        switch target {
        case .whole: names = false
        case .ofItem(_, _, let itemId, _): names = itemId == item.itemId
        case .matching(_, _, let filterJson, let subtreeOf, let relatedTo):
            names = subtreeOf == item.itemId || relatedTo == item.itemId
                || filterJson.contains("\"\(item.itemId)\"")
        }
        guard item.everything || names else { return self }
        let moved: CollectionTarget
        switch target {
        case .whole(let key?, _, let owner):
            moved = .whole(databaseKey: key, databaseId: nil, ownerModuleId: owner)
        case .ofItem:
            moved = target
        case .matching(let key?, _, let filterJson, let subtreeOf, let relatedTo):
            moved = .matching(
                databaseKey: key, databaseId: nil, filterJson: filterJson, subtreeOf: subtreeOf, relatedTo: relatedTo
            )
        case .whole, .matching:
            // A database a person created has no key to find it by in the other tenant.
            return .collectionItem(
                itemId: item.itemId,
                databaseKey: item.everything ? "projects" : nil,
                tab: tab,
                space: item.to
            )
        }
        return .collection(moved, tab: tab, space: item.to)
    }

    private func movedMail(_ start: MailListStart, title: String?, tab: AppTab, by item: MovedItem) -> AppDestination {
        var moved = start
        if let project = start.spaceProject {
            guard item.everything || project.projectId == item.itemId else { return self }
            if let tenant = item.to {
                moved.spaceProject = MailSpaceProjectRef(spaceId: tenant, projectId: project.projectId)
            } else {
                moved.spaceProject = nil
                moved.projectId = project.projectId
            }
            return .mailList(moved, title: title, tab: tab)
        }
        guard item.from == nil, let projectId = start.projectId, projectId == item.itemId, let tenant = item.to else {
            return self
        }
        return .projectMail(projectId: projectId, tab: tab, space: tenant)
    }
}
