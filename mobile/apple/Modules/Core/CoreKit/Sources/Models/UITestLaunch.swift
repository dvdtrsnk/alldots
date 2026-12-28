import Foundation

/// What a Debug launch asks for through its environment, so that the UI tests and the hosted unit tests run against
/// a server and a session they own instead of whatever the device holds. A Release build never reads the environment:
/// `current` is `empty` there and no other value can be made.
///
/// - `ALLDOTS_UI_TEST_SERVER_URL` (`http://127.0.0.1:<port>` or `http://localhost:<port>`), `ALLDOTS_UI_TEST_EMAIL`
///   and `ALLDOTS_UI_TEST_PASSWORD`, all three: the stored session and the stored choice of the deployment are ended,
///   the app uses that server and signs in with those credentials, the way a preview build does with its preview
///   backend.
/// - `ALLDOTS_UI_TEST_SIGNED_OUT=1`: the stored session is ended, and nothing signs in.
/// - `ALLDOTS_UNIT_TEST_HOST=1`: the host of the unit tests keeps its session, server choice and offline data in
///   memory, as `SharedScreenModelFactory.SessionStore.memory` does.
public struct UITestLaunch: Equatable, Sendable {

    // MARK: - Properties
    /// The server of the test run and the sign-in of its user; `nil` unless the launch carries all three values.
    public let server: PreviewConfiguration?
    /// Whether the session the device stores is ended before the app reads it.
    public let endsStoredSession: Bool
    /// Whether the process keeps everything in memory instead of the Keychain, the user defaults and the disk.
    public let usesMemoryStore: Bool

    /// What the process was launched with; nothing in a Release build.
    public static let current: UITestLaunch = {
        #if DEBUG
        UITestLaunch(environment: ProcessInfo.processInfo.environment)
        #else
        UITestLaunch.empty
        #endif
    }()

    /// A launch that asks for nothing.
    static let empty = UITestLaunch(server: nil, endsStoredSession: false, usesMemoryStore: false)

    // MARK: - Init
    private init(server: PreviewConfiguration?, endsStoredSession: Bool, usesMemoryStore: Bool) {
        self.server = server
        self.endsStoredSession = endsStoredSession
        self.usesMemoryStore = usesMemoryStore
    }

    #if DEBUG
    /// Reads the keys above from `environment`. A server address that is not plain HTTP to this machine's loopback with
    /// a port, or a server value without the other two, leaves the server out.
    init(environment: [String: String]) {
        let server = Self.server(in: environment)
        self.init(
            server: server,
            endsStoredSession: server != nil || environment["ALLDOTS_UI_TEST_SIGNED_OUT"] == "1",
            usesMemoryStore: environment["ALLDOTS_UNIT_TEST_HOST"] == "1"
        )
    }

    private static func server(in environment: [String: String]) -> PreviewConfiguration? {
        guard
            let address = environment["ALLDOTS_UI_TEST_SERVER_URL"],
            let email = environment["ALLDOTS_UI_TEST_EMAIL"], !email.isEmpty,
            let password = environment["ALLDOTS_UI_TEST_PASSWORD"], !password.isEmpty,
            let components = URLComponents(string: address),
            components.scheme == "http",
            let host = components.host, host == "127.0.0.1" || host == "localhost",
            let port = components.port,
            components.user == nil, components.password == nil, components.query == nil, components.fragment == nil,
            components.path.isEmpty || components.path == "/"
        else { return nil }
        return PreviewConfiguration(
            serverURL: "http://\(host):\(port)",
            label: "ui-test",
            iteration: port,
            email: email,
            password: password
        )
    }
    #endif

    // MARK: - Stored session
    /// Ends the session the Keychain holds when the launch asks for it, and with a test server forgets the deployment
    /// an earlier launch chose in the debug menu, so that the app starts on the test server and signs in to it; the
    /// first call of the process does it, every later one finds it done.
    static let endedStoredSession: Void = {
        if current.endsStoredSession { KeychainSessionStorage().save(session: nil) }
        if current.server != nil { DefaultsServerEnvironmentStorage.forgetChoice() }
    }()
}
