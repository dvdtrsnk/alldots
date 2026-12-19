import AppIntents
import CoreKit
import Foundation

/// The action of the Shortcuts automation "App is opened": it pauses the person before an app they chose. It runs in
/// the background and answers at once with nothing to open while the App blocking app module is off, the few seconds
/// after the person was let through to this app are still open (opening the app starts the automation again) or the
/// return window the person set is still open on the server. Otherwise it answers with `ShowAppPauseIntent`, which the
/// system runs with the app open and which shows the pause. It opens the app itself only through that intent, so the
/// system offers no "Open When Run" choice. The person types the name and the link, so it serves apps the catalog
/// `PauseCurrentAppIntent` reads does not hold.
struct PauseBeforeAppIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.pauseBeforeApp.title"
    static let description = IntentDescription("intent.pauseBeforeApp.description")
    static let supportedModes: IntentModes = .background
    /// The pause reads the person's session, so the device must be unlocked.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    // MARK: - Parameters
    @Parameter(
        title: "intent.pauseBeforeApp.appName",
        description: "intent.pauseBeforeApp.appName.description"
    )
    var appName: String

    @Parameter(
        title: "intent.pauseBeforeApp.appLink",
        description: "intent.pauseBeforeApp.appLink.description"
    )
    var appLink: URL?

    // MARK: - Methods
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog & OpensIntent {
        guard let show = await Self.pause(appName: appName, appLink: appLink) else {
            return .result(dialog: "intent.pauseBeforeApp.skipped")
        }
        return .result(opensIntent: show, dialog: "intent.pauseBeforeApp.opening")
    }

    /// The intent this run answers with for `appName`: `ShowAppPauseIntent` carrying the name and the link, or none
    /// while the window of grace of this app is open, the app module is off or the return window of this app is open.
    /// The grace is asked first, so a run inside it costs no request; the return window is asked last, and the
    /// backend asks about the pauses only when the person set a window.
    @MainActor
    static func pause(
        appName: String,
        appLink: URL?,
        catalog: AppBlockingCatalog = .bundled,
        backend: any AppPauseBackend = SharedAppBlockingPauses.shared,
        grace: PauseGrace = .shared
    ) async -> ShowAppPauseIntent? {
        let appName = appName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !grace.take(for: appName), await backend.isEnabled() else { return nil }
        guard !(await backend.wasOpenedRecently(appKey: catalog.appKey(forName: appName))) else { return nil }
        let show = ShowAppPauseIntent()
        show.appName = appName
        show.appLinks = appLink.map { [$0] } ?? []
        show.opensNothing = false
        return show
    }
}
