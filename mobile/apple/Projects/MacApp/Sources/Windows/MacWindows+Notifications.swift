import CoreKit
import Foundation
import MacKit

// MARK: - Notifications
extension MacWindows {

    /// One of a shared space or of an approval opens nothing: this app has no page for it.
    func show(_ target: NotificationTarget) {
        switch target {
        case .event(let id, nil): show(.item(kind: .event, id: id), .peek)
        case .task(let id, nil): show(.item(kind: .task, id: id), .peek)
        case .invitations: show(.invitations, .current)
        case .projectInvitations: showProjectInvitations()
        case .project(let id, let spaceId):
            inFront { $0.openSharedProject(id: id, spaceId: spaceId, name: nil) }
        case .projects: show(.allProjects, .current)
        case .event, .task, .spaces, .approval, .item: break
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
