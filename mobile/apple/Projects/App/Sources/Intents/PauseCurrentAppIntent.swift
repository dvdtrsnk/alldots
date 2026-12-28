import AppIntents
import CoreKit
import Foundation

/// The action of the Shortcuts automation "App is opened" that pauses the person before the app that started it. The
/// automation passes the output of "Get Current App", the name the phone shows under the icon, and the action looks it
/// up in the bundled catalog. It runs in the background and answers at once with nothing to open while the App blocking
/// app module is off, the few seconds after the person was let through to this app are still open (opening the app
/// starts the automation again) or, for an app of the catalog, the return window the person set is still open on the
/// server. Otherwise it answers with `ShowAppPauseIntent` for an app of the catalog and with
/// `ShowUnknownAppIntent` for a name the catalog lacks.
struct PauseCurrentAppIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.pauseCurrentApp.title"
    static let description = IntentDescription("intent.pauseCurrentApp.description")
    static let supportedModes: IntentModes = .background
    /// The pause reads the person's session, so the device must be unlocked.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    // MARK: - Parameters
    @Parameter(
        title: "intent.pauseCurrentApp.appName",
        description: "intent.pauseCurrentApp.appName.description"
    )
    var appName: String?

    // MARK: - Methods
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog & OpensIntent {
        switch await Self.answer(appName: appName) {
        case .nothing:
            return .result(dialog: "intent.pauseCurrentApp.nothing")
        case .skipped:
            return .result(dialog: "intent.pauseBeforeApp.skipped")
        case .pause(let show):
            return .result(opensIntent: show, dialog: "intent.pauseBeforeApp.opening")
        case .unknown(let show):
            return .result(opensIntent: show, dialog: "intent.pauseCurrentApp.unknown")
        }
    }

    // MARK: - Answer
    /// What a run ends with.
    enum Answer {
        /// The automation passed no name: nothing is paused and nothing is recorded.
        case nothing
        /// The module is off, the window of grace of this app is open or its return window is.
        case skipped
        case pause(ShowAppPauseIntent)
        case unknown(ShowUnknownAppIntent)
    }

    /// The answer of a run for `appName`. The grace is asked first, so a run inside it costs no request, and it holds
    /// for an app the catalog does not know as well. The return window is asked last, for an app of the catalog only,
    /// because only those pauses are kept under a bundle id; the backend reads the settings and asks about the
    /// pauses only when the person set a window.
    @MainActor
    static func answer(
        appName: String?,
        catalog: AppBlockingCatalog = .bundled,
        backend: any AppPauseBackend = SharedAppBlockingPauses.shared,
        grace: PauseGrace = .shared
    ) async -> Answer {
        guard let name = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else {
            return .nothing
        }
        guard !grace.take(for: name), await backend.isEnabled() else { return .skipped }
        guard let entry = catalog.entry(forName: name) else {
            let show = ShowUnknownAppIntent()
            show.appName = name
            return .unknown(show)
        }
        guard !(await backend.wasOpenedRecently(appKey: entry.id)) else { return .skipped }
        let show = ShowAppPauseIntent()
        show.appName = name
        show.appLinks = entry.openLinks
        show.opensNothing = entry.openLinks.isEmpty
        return .pause(show)
    }
}
