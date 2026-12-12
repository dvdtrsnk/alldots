/// How the Auth feature asks the app to show something. The app owns every sheet.
@MainActor
public protocol AuthRouting: AnyObject {

    /// The hidden debug menu of the sign-in form, where the deployment the app signs in to is chosen.
    func showDebugMenu()
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewAuthRouter: AuthRouting {

    // MARK: - Protocol conformance
    func showDebugMenu() {}
}
