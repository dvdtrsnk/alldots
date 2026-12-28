/// How the Spaces feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol SpacesRouting: AnyObject {

    /// The person opened the settings of a space.
    func showSettings(spaceId: String)

    /// The space of the open settings is gone for the person: they left it, it was deleted, or they lost access.
    func closeSettings()
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewSpacesRouter: SpacesRouting {

    // MARK: - Protocol conformance
    func showSettings(spaceId: String) {}

    func closeSettings() {}
}
