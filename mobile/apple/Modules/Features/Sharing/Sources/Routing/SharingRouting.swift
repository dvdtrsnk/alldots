/// How the Sharing feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol SharingRouting: AnyObject {

    /// The person accepted an invitation to a project.
    func openProject(projectId: String, spaceId: String, name: String)

    /// The person left the project of the open sheet or deleted it.
    func closeProject()
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewSharingRouter: SharingRouting {

    // MARK: - Protocol conformance
    func openProject(projectId: String, spaceId: String, name: String) {}

    func closeProject() {}
}
