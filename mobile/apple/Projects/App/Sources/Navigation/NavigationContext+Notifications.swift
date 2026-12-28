import CoreKit

// MARK: - Notifications
extension NavigationContext {

    /// Opens what a tapped notification leads to. A request of Semp opens in `chat`, on the approvals with that
    /// request, over the page an open chat shows, so that a message being written there stays; the rest opens on the
    /// Calendar tab (the Podrobnosti sheet of the event or the task, the invitations sheet, the profile sheet on the
    /// spaces page) or, for what is about a shared project, on the Overview (the profile sheet with the waiting
    /// invitations, the project, the list of projects). The tab's stack may not exist yet when the app was launched by
    /// the tap; the route then waits until the tab appears.
    func open(_ target: NotificationTarget, chat: SempChatPresenter) {
        switch target {
        case .event(let id, let spaceId):
            whenShown(.calendar) { $0.showDetails(kind: .event, id: id, from: .calendar, space: spaceId) }
        case .task(let id, let spaceId):
            whenShown(.calendar) { $0.showDetails(kind: .task, id: id, from: .calendar, space: spaceId) }
        case .invitations:
            whenShown(.calendar) { $0.presentSheet(.invitations, from: .calendar) }
        case .spaces:
            whenShown(.calendar) { $0.presentSheet(.profile(opening: [.page(.spaces)]), from: .calendar) }
        case .projectInvitations:
            showProjectInvitations()
        case .project(let id, let spaceId):
            showSharedProject(projectId: id, spaceId: spaceId)
        case .projects:
            showProjects()
        case .item(let id, let databaseKey, let spaceId):
            showItemOfFailedMove(id: id, databaseKey: databaseKey, space: spaceId)
        case .approval(let id, let spaceId):
            guard !isBlocked else { return }
            chat.show(.approval(id: id, spaceId: spaceId))
        }
    }
}

// MARK: - Private
private extension NavigationContext {

    /// The item a failed move left where it was, over whatever is shown: a task and an event as their own targets,
    /// anything else as its page on the Overview.
    func showItemOfFailedMove(id: String, databaseKey: String, space: String?) {
        guard !isBlocked else { return }
        leaveAllSheets()
        switch databaseKey {
        case "tasks": whenShown(.calendar) { $0.showDetails(kind: .task, id: id, from: .calendar, space: space) }
        case "events": whenShown(.calendar) { $0.showDetails(kind: .event, id: id, from: .calendar, space: space) }
        default:
            showOnOverview(.collectionItem(itemId: id, databaseKey: databaseKey, tab: .overview, space: space))
        }
    }
}
