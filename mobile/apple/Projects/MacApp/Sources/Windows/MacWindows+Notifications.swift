import CoreKit
import Foundation
import MacKit

// MARK: - Notifications
extension MacWindows {

    /// An event or a task opens aside in its tenant, a request for approval on the page of the requests, and an item a
    /// move left where it was on its page; one about the shared spaces opens nothing.
    func show(_ target: NotificationTarget) {
        switch target {
        case .event(let id, let spaceId): show(.item(kind: .event, id: id, spaceId: spaceId), .peek)
        case .task(let id, let spaceId): show(.item(kind: .task, id: id, spaceId: spaceId), .peek)
        case .approval: show(.semp(.approvals), .current)
        case .invitations: show(.invitations, .current)
        case .projectInvitations: showProjectInvitations()
        case .project(let id, let spaceId):
            inFront { $0.openSharedProject(id: id, spaceId: spaceId, name: nil) }
        case .projects: show(.allProjects, .current)
        case .item(let id, let databaseKey, let spaceId):
            show(.item(id: id, databaseKey: databaseKey, spaceId: spaceId), .current)
        case .spaces: break
        }
    }

    /// The Settings window opens only for a signed-in person, and a notification may have started the app: the window
    /// in front waits for the person, and the settings open a turn later, once the person is stored.
    private func showProjectInvitations() {
        inFront { [weak self] _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.openSettings(.projectInvitations) } }
        }
    }
}
