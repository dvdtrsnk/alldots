import AppIntents
import Foundation

/// Shows the screen that explains how to add an app the catalog does not know: the system runs it with the app open
/// when `PauseCurrentAppIntent` answers with it. It asks the process's `UnknownAppPresenter`, which one scene of the
/// app shows, and ends at once. It is not offered on its own in Shortcuts.
struct ShowUnknownAppIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.showUnknownApp.title"
    static let isDiscoverable = false
    /// Foreground only: the screen needs the app on screen, and no choice is left to the person.
    static let supportedModes: IntentModes = .foreground(.immediate)
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    // MARK: - Parameters
    @Parameter(title: "intent.pauseCurrentApp.appName")
    var appName: String

    // MARK: - Methods
    @MainActor
    func perform() async throws -> some IntentResult {
        UnknownAppPresenter.shared.present(appName: appName)
        return .result()
    }
}
