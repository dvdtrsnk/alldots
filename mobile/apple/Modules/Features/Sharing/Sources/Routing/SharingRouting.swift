/// How the Sharing feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol SharingRouting: AnyObject {

    /// The person accepted an invitation to a project.
    func openProject(projectId: String, spaceId: String, name: String)

    /// The person left the project of the open sheet or deleted it.
    func closeProject()

    /// The project whose deletion the person asked for is gone, after the sheet was closed: its page, if it is still in
    /// front, is left, and no other page.
    func closeAbandonedProject()
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewSharingRouter: SharingRouting {

    // MARK: - Protocol conformance
    func openProject(projectId: String, spaceId: String, name: String) {}

    func closeProject() {}

    func closeAbandonedProject() {}
}
