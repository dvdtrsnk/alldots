import CoreKit

// MARK: - Project
extension MailThreadsState {

    /// Whether the list holds the threads of one project only, the person's own or one of a space.
    var isNarrowedToProject: Bool { projectId != nil || spaceProject != nil }
}
