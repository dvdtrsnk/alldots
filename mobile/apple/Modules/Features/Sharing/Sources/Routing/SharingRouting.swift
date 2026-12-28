import CoreKit
/// What was typed for an invitation when the sheet closed over an event that stands in the way.
public struct SharingDraft: Equatable, Sendable {

    public let email: String
    public let role: SpaceRole

    public init(email: String, role: SpaceRole) {
        self.email = email
        self.role = role
    }
}

/// How the Sharing feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol SharingRouting: AnyObject {

    /// The person accepted an invitation to a project.
    func openProject(projectId: String, spaceId: String, name: String)

    /// The person tapped an event that stands in the way; the sheet closes and the event opens, in the space
    /// `spaceId` when it belongs to a shared project.
    func openEvent(itemId: String, spaceId: String?)

    /// Keeps `draft` for the next sheet of the same project.
    func keepDraft(_ draft: SharingDraft)

    /// The draft kept for the project of this sheet, which is then forgotten.
    func takeDraft() -> SharingDraft?

    /// The person left the project of the open sheet or deleted it.
    func closeProject()

    /// The project whose deletion the person asked for is gone, after the sheet was closed: its page, if it is still in
    /// front, is left, and no other page.
    func closeAbandonedProject()

    /// Runs `wait`, which follows a deletion whose sheet was closed, until it returns, and cancels it when the session
    /// or the window ends.
    func awaitAbandonedDeletion(_ wait: @escaping @MainActor () async -> Void)
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewSharingRouter: SharingRouting {

    // MARK: - Protocol conformance
    func openProject(projectId: String, spaceId: String, name: String) {}

    func openEvent(itemId: String, spaceId: String?) {}

    func keepDraft(_ draft: SharingDraft) {}

    func takeDraft() -> SharingDraft? { nil }

    func closeProject() {}

    func closeAbandonedProject() {}

    func awaitAbandonedDeletion(_ wait: @escaping @MainActor () async -> Void) {}
}
