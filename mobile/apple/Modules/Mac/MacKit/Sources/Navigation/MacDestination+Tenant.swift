import CoreKit

/// What becomes of a page when something moved to another tenant or was lost.
public enum MacPageChange: Equatable {

    case stays
    case becomes(MacDestination)
    /// The page has nothing to show any more and leaves its place.
    case goes
}

// MARK: - Tenant
extension MacDestination {

    /// The tenant of what the page shows; nil is the person's own, and also a page that names no tenant.
    public var spaceId: String? {
        switch self {
        case .item(_, _, let spaceId), .meeting(_, let spaceId), .collection(_, let spaceId),
             .collectionItem(_, _, let spaceId), .note(_, _, _, let spaceId), .projectAgent(_, let spaceId),
             .transcript(_, let spaceId), .semp(.run(_, _, let spaceId)):
            spaceId
        case .projectMail(_, let spaceId, _):
            spaceId
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .mail, .mailThread, .mailCompose,
             .projectMailSignals, .semp, .habits, .habit, .sleep, .recordings, .trash, .settings, .pending:
            nil
        }
    }

    /// The page without the names of the pages above it when it is a note of a shared project: they would stay when
    /// the person loses the project.
    public var withoutSharedTrail: MacDestination {
        guard case .note(let itemId, _, let focusTitle, let spaceId?) = self else { return self }
        return .note(itemId: itemId, focusTitle: focusTitle, spaceId: spaceId)
    }

    /// What becomes of a page that was stored with those names.
    public var changeWithoutSharedTrail: MacPageChange {
        withoutSharedTrail == self ? .stays : .becomes(withoutSharedTrail)
    }

    /// What becomes of the page when `item` is in another tenant.
    public func change(by item: MovedItem) -> MacPageChange {
        // Everything of a shared project came back to the person.
        let everything = item.everything && item.from != nil
        func isConcerned(_ id: String) -> Bool { spaceId == item.from && (id == item.itemId || everything) }
        switch self {
        case .item(let kind, let id, _) where isConcerned(id):
            return .becomes(.item(kind: kind, id: id, spaceId: item.to))
        case .meeting(let eventId, _) where isConcerned(eventId):
            return .becomes(.meeting(eventId: eventId, spaceId: item.to))
        case .collectionItem(let id, let databaseKey, _) where isConcerned(id):
            return .becomes(.collectionItem(id: id, databaseKey: databaseKey, spaceId: item.to))
        case .note(let itemId, let trail, let focusTitle, _) where isConcerned(itemId):
            return .becomes(.note(itemId: itemId, trail: trail, focusTitle: focusTitle, spaceId: item.to))
        case .transcript(let recordingId, _) where isConcerned(recordingId):
            return .becomes(.transcript(recordingId: recordingId, spaceId: item.to))
        case .projectAgent(let projectId, _) where isConcerned(projectId):
            return .becomes(.projectAgent(projectId: projectId, spaceId: item.to))
        case .collection(let target, let spaceId)
            where spaceId == item.from
                && (everything || target.ownerItemId == item.itemId || target.filteredItemId == item.itemId):
            return .becomes(Self.collection(target, movedTo: item.to))
        // The runs of a shared project end with the sharing; the person's own runs stay theirs.
        case .semp(.run(_, _, let spaceId?)) where spaceId == item.from && everything:
            return .goes
        // The mail of a moved project is the mail of the project where it is now; a project that is the person's own
        // again has the person's mail of it.
        case .projectMail(let projectId, let spaceId, let thread)
            where spaceId == item.from && (projectId == item.itemId || everything):
            guard let to = item.to else { return .becomes(.mail(MailListStart(projectId: projectId))) }
            return .becomes(.projectMail(projectId: projectId, spaceId: to, thread: thread))
        // Mail signals are of the person's own projects; a shared one has its page instead.
        case .projectMailSignals(let projectId)
            where item.from == nil && item.to != nil && projectId == item.itemId:
            return .becomes(.project(id: projectId, spaceId: item.to))
        case .item, .meeting, .collectionItem, .note, .transcript, .projectAgent, .collection, .semp, .projectMail,
             .projectMailSignals, .start, .inbox, .journal, .calendar, .invitations, .tasks, .mail, .mailThread,
             .mailCompose, .habits, .habit, .sleep, .recordings, .trash, .settings, .pending:
            return .stays
        }
    }

    /// Whether the page shows something of the lost space `spaceId`, whose projects are `projects`.
    public func isLost(with spaceId: String, projects: Set<String>) -> Bool {
        if self.spaceId == spaceId { return true }
        let projectId: String? = switch self {
        case .tasks(let start): start.projectId
        case .mail(let start, _): start.projectId
        case .projectMailSignals(let projectId), .projectMail(let projectId, _, _): projectId
        case .item, .meeting, .collectionItem, .note, .transcript, .projectAgent, .collection, .semp, .start, .inbox,
             .journal, .calendar, .invitations, .mailThread, .mailCompose, .habits, .habit, .sleep, .recordings, .trash,
             .settings, .pending:
            nil
        }
        return projectId.map(projects.contains) ?? false
    }

    /// The collection `target` in the tenant `spaceId`. The id of a database, unlike its key, is another in each
    /// tenant, so a collection without a key is replaced by the page of the item it hangs on.
    private static func collection(_ target: CollectionTarget, movedTo spaceId: String?) -> MacDestination {
        switch target {
        case .whole(let databaseKey?, _, let ownerModuleId):
            return .collection(
                .whole(databaseKey: databaseKey, databaseId: nil, ownerModuleId: ownerModuleId), spaceId: spaceId
            )
        case .ofItem:
            return .collection(target, spaceId: spaceId)
        case .matching(let databaseKey?, _, let filterJson, let subtreeOf, let relatedTo):
            return .collection(
                .matching(
                    databaseKey: databaseKey, databaseId: nil, filterJson: filterJson, subtreeOf: subtreeOf,
                    relatedTo: relatedTo
                ),
                spaceId: spaceId
            )
        case .whole(nil, _, _), .matching(nil, _, _, _, _):
            guard let itemId = target.ownerItemId ?? target.filteredItemId else { return .allProjects }
            return .project(id: itemId, spaceId: spaceId)
        }
    }
}
