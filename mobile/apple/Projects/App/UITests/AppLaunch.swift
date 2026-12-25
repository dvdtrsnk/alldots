import XCTest

/// The test server of the run, read from the environment of the test runner: `check-changed.mjs` and `verify` start
/// it and pass its values as `TEST_RUNNER_ALLDOTS_UI_TEST_*`, which `xcodebuild` hands over without the prefix.
enum UITestServer {

    static let serverUrl = value("ALLDOTS_UI_TEST_SERVER_URL")
    static let email = value("ALLDOTS_UI_TEST_EMAIL")
    static let password = value("ALLDOTS_UI_TEST_PASSWORD")
    /// The name of the one space the server holds; flows that open a space look for it by this name.
    static let spaceName = value("ALLDOTS_UI_TEST_SPACE_NAME") ?? "UI test space"
    /// The title of the task the server seeded in that space, dated today and assigned to the owner.
    static let taskTitle = "UI test task"
    /// The name of the open project the server seeded in that space, which the owner owns.
    static let projectName = "UI test project"
    /// The name of the owner's own project the server seeded with a subpage in its notes, and that subpage's title.
    static let ownProjectName = "UI test own project one"
    static let subpageTitle = "UI test subpage"
    /// The title of the all-day event the server seeded in that space's calendar, dated today.
    static let eventTitle = "UI test event"

    /// Whether the runner has the address and the sign-in of a test server.
    static var isAvailable: Bool { serverUrl != nil && email != nil && password != nil }

    private static func value(_ key: String) -> String? {
        ProcessInfo.processInfo.environment[key].flatMap { $0.isEmpty ? nil : $0 }
    }
}

// MARK: - Launching
extension XCUIApplication {

    /// Launches the app signed in to the test server with the server's user. The app ends the session the simulator
    /// holds and signs in again, so a session of a server that no longer runs cannot reach the flow. Without a test
    /// server in the runner's environment the app launches as it is, with whatever session the simulator holds.
    @MainActor
    func launchSignedIn() {
        if let serverUrl = UITestServer.serverUrl, let email = UITestServer.email,
           let password = UITestServer.password {
            launchEnvironment["ALLDOTS_UI_TEST_SERVER_URL"] = serverUrl
            launchEnvironment["ALLDOTS_UI_TEST_EMAIL"] = email
            launchEnvironment["ALLDOTS_UI_TEST_PASSWORD"] = password
        }
        launch()
    }

    /// Launches the app with the session the simulator holds ended, so that it shows the sign-in form.
    @MainActor
    func launchSignedOut() {
        launchEnvironment["ALLDOTS_UI_TEST_SIGNED_OUT"] = "1"
        launch()
    }
}
