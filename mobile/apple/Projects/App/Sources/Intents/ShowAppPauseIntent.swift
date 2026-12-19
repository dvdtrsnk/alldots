import AppIntents
import CoreKit
import Foundation

/// Shows the pause chip: the system runs it with the app open when `PauseBeforeAppIntent` answers with it. It starts
/// the pause in the process's `AppPausePresenter`, which one scene of the app shows. When the person's own Shortcuts
/// action opens the app (no link and a target to open), it waits for the pause to end and stops the Shortcut when the
/// person stayed, so its next action never opens the app they did not go on to. With links the app opens itself, and
/// for an app nothing can open the pause only closes; both end the run at once. It is not offered on its own in
/// Shortcuts.
struct ShowAppPauseIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.showAppPause.title"
    static let isDiscoverable = false
    /// Foreground only: the chip needs the app on screen, and no choice is left to the person.
    static let supportedModes: IntentModes = .foreground(.immediate)
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    // MARK: - Parameters
    @Parameter(title: "intent.pauseBeforeApp.appName")
    var appName: String

    /// The links that open the app, in the order they are tried.
    @Parameter(title: "intent.pauseBeforeApp.appLink")
    var appLinks: [URL]

    /// Whether the app is known but nothing opens it, so the pause ends with a plain close.
    @Parameter(title: "intent.showAppPause.opensNothing", default: false)
    var opensNothing: Bool

    // MARK: - Methods
    @MainActor
    func perform() async throws -> some IntentResult {
        let opening: AppPausePresenter.Opening =
            opensNothing ? .nothing : appLinks.isEmpty ? .nextAction : .links(appLinks)
        try await Self.run(
            appName: appName,
            appKey: AppBlockingCatalog.bundled.appKey(forName: appName),
            opening: opening,
            presenter: .shared
        )
        return .result()
    }

    /// Starts the pause and, when the person's own next action opens the app, waits for how it ends; throws
    /// `PauseStayed` when the person stayed.
    @MainActor
    static func run(
        appName: String,
        appKey: String,
        opening: AppPausePresenter.Opening,
        presenter: AppPausePresenter
    ) async throws {
        await presenter.begin(appName: appName, appKey: appKey, opening: opening)
        guard opening == .nextAction else { return }
        guard await presenter.end() == .opened else { throw PauseStayed() }
    }
}

/// The person stayed in Alldots, so the Shortcut that asked for the pause stops here.
struct PauseStayed: Error, CustomLocalizedStringResourceConvertible {

    var localizedStringResource: LocalizedStringResource { "intent.pauseBeforeApp.stayed" }
}
