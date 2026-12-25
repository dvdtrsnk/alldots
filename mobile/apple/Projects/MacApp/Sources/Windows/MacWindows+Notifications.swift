import CoreKit
import MacKit

// MARK: - Notifications
extension MacWindows {

    /// One of a shared space, about spaces or projects, or of an approval opens nothing: this app has no page for it.
    func show(_ target: NotificationTarget) {
        switch target {
        case .event(let id, nil): show(.item(kind: .event, id: id), .peek)
        case .task(let id, nil): show(.item(kind: .task, id: id), .peek)
        case .invitations: show(.invitations, .current)
        case .event, .task, .spaces, .projectInvitations, .project, .projects, .approval: break
        }
    }
}
