import CoreKit
import Foundation

/// What a preview build does around its thread's preview backend: it checks that the backend answers, goes back to
/// the development deployment when it does not, signs the preview user in whenever the sign-in form shows while the
/// preview is the chosen deployment. A normal build has no `PreviewConfiguration`, and every method returns at
/// once.
@MainActor
final class PreviewSupport: ObservableObject {

    // MARK: - Published Properties
    /// The deployment the app signs in to, as last read; `nil` until the first read.
    @Published private(set) var selected: ServerEnvironment?
    /// Whether the person was told that the app left the preview; the alert sets it to false when closed.
    @Published var showsFallbackNotice = false

    // MARK: - Properties
    private(set) var configuration: PreviewConfiguration?
    let log: PreviewLog
    private let answers: @Sendable (String) async -> Bool
    private let reaching: @Sendable (PreviewConfiguration) async -> PreviewConfiguration
    private var starting: Task<Void, Never>?
    private var isSigningIn = false
    /// How many times a sign-in that could not reach the server is tried, with `retryDelay` between: the first request
    /// of a phone whose VPN is still waking up often fails.
    private static let signInAttempts = 8
    private let retryDelay: Duration
    private let defaults: UserDefaults
    /// The build whose first launch checked whose session the app held; each build checks once.
    private static let sessionStampKey = "cz.alldots.preview.sessionStamp"
    /// How long the stored session may take to be read and a sign-out to end. A server that is gone can keep the check
    /// of the session waiting for 30 seconds, the request timeout of the shared `ApiClient`.
    private let sessionTimeout: Duration

    // MARK: - Init
    init(
        configuration: PreviewConfiguration? = .current,
        answers: @escaping @Sendable (String) async -> Bool = PreviewSupport.healthz,
        reaching: @escaping @Sendable (PreviewConfiguration) async -> PreviewConfiguration = PreviewSupport.reaching,
        retryDelay: Duration = .seconds(2),
        sessionTimeout: Duration = .seconds(35),
        defaults: UserDefaults = .standard,
        log: PreviewLog = PreviewLog()
    ) {
        self.defaults = defaults
        self.log = log
        self.configuration = configuration
        self.answers = answers
        self.reaching = reaching
        self.retryDelay = retryDelay
        self.sessionTimeout = sessionTimeout
    }

    // MARK: - Start
    /// Once per scene: when the preview is the chosen deployment and does not answer twice in a row, goes back to
    /// development. A short outage of the phone's network is no reason to give up, so the second try waits a moment.
    func start(models: any ScreenModelFactory) async {
        guard configuration != nil else { return }
        if starting == nil {
            starting = Task { await resolve(models) }
        }
        await starting?.value
    }

    /// Reads the chosen deployment again, which the debug menu may have changed.
    func refresh(models: any ScreenModelFactory) {
        guard configuration != nil else { return }
        let now = models.makeServerEnvironment().state.selected
        if now != selected { log.record("chosen deployment is now \(String(describing: now))") }
        selected = now
    }

    private func resolve(_ models: any ScreenModelFactory) async {
        guard let built = configuration else { return }
        let configuration = await reaching(built)
        self.configuration = configuration
        let environment = models.makeServerEnvironment()
        selected = environment.state.selected
        log.record("launch: chosen deployment \(String(describing: environment.state.selected))")
        Task { [weak log] in await log?.recordEnvironment(configuration: configuration) }
        guard environment.state.selected == .preview else { return }
        if await reachable(configuration.serverURL) {
            log.record("preview backend answers; staying on it")
            await endSessionOfAnotherBackend(models: models, configuration: configuration)
            return
        }
        log.record("preview backend did not answer twice; going back to development")
        environment.send(.select(.development))
        for await state in environment.states() where state.selected == .development && !state.isSwitching { break }
        selected = .development
        showsFallbackNotice = true
    }

    /// Once per build, when the preview is the chosen deployment: a session that belongs to another backend or user,
    /// as an earlier preview build left it, is signed out, so that the sign-in form shows and `watch` signs the
    /// preview user of this build in. So is a session whose server cannot be reached while this preview answers: the
    /// device keeps nothing of its person and could not open it, and the server may be an earlier preview's that is
    /// gone. Installing a build over another preview's build then needs no manual sign-out.
    /// A session of this preview's backend and user is kept, and so is the choice of a build that already checked.
    private func endSessionOfAnotherBackend(models: any ScreenModelFactory, configuration: PreviewConfiguration) async {
        guard defaults.string(forKey: Self.sessionStampKey) != configuration.stamp else { return }
        let session = models.makeSession()
        guard let state = await settled(session, where: { $0 != .restoring }) else {
            log.record("session check: the stored session was not read in time; checking again next launch")
            return
        }
        switch state {
        case .restoring, .signedOut:
            defaults.set(configuration.stamp, forKey: Self.sessionStampKey)
            return
        case .unreachable:
            log.record("session check: a session that cannot be reached is signed out for \(configuration.email)")
        case .signedIn(let user):
            let addresses = [configuration.serverURL, configuration.localServerURL].compactMap { $0 }.map(Self.trimmed)
            if user.email == configuration.email, addresses.contains(Self.trimmed(user.serverUrl)) {
                defaults.set(configuration.stamp, forKey: Self.sessionStampKey)
                return
            }
            log.record("session check: \(user.email) on \(user.serverUrl) is signed out for \(configuration.email)")
        }
        session.send(.signOut)
        if await settled(session, where: { $0 == .signedOut }) == nil {
            log.record("session check: the sign-out did not end in time; checking again next launch")
            return
        }
        defaults.set(configuration.stamp, forKey: Self.sessionStampKey)
    }

    private static func trimmed(_ url: String) -> String { url.hasSuffix("/") ? String(url.dropLast()) : url }

    /// The first state of `session` that satisfies `matches`, or `nil` when none does within `sessionTimeout`.
    private func settled(
        _ session: any SessionScreenModel,
        where matches: @escaping @Sendable (SessionState) -> Bool
    ) async -> SessionState? {
        let reading = Task { @MainActor () -> SessionState? in
            for await state in session.states() where matches(state) { return state }
            return nil
        }
        let timer = Task {
            try? await Task.sleep(for: sessionTimeout)
            reading.cancel()
        }
        return await withTaskCancellationHandler {
            let state = await reading.value
            timer.cancel()
            return state
        } onCancel: {
            reading.cancel()
            timer.cancel()
        }
    }

    private func reachable(_ serverURL: String) async -> Bool {
        for attempt in 0..<2 {
            if await answers(serverURL) { return true }
            if attempt == 0 { try? await Task.sleep(for: .seconds(1.5)) }
        }
        return false
    }

    // MARK: - Sign-in
    /// Runs while the sign-in form is on screen: signs the preview user in at once when the preview is the chosen
    /// deployment, and again whenever the choice becomes the preview, which the debug menu does by storing it after
    /// the sign-out it needs. The choice is read from the stored value each second, so no sheet or screen event has
    /// to be seen. A refused sign-in is not repeated until the choice changes.
    func watch(models: any ScreenModelFactory) async {
        guard configuration != nil else { return }
        var wasPreview = false
        while !Task.isCancelled {
            await start(models: models)
            refresh(models: models)
            let isPreview = selected == .preview
            if isPreview, !wasPreview { await signInIfNeeded(models: models) }
            wasPreview = isPreview
            try? await Task.sleep(for: .seconds(1))
        }
    }

    /// Signs the preview user in while the preview is the chosen deployment. The preview user is created with the
    /// preview's database and exists nowhere else; the sign-in is the ordinary one, so a refused sign-in shows on
    /// the form as any other.
    func signInIfNeeded(models: any ScreenModelFactory) async {
        guard let configuration, !isSigningIn else { return }
        await start(models: models)
        refresh(models: models)
        guard selected == .preview else { return }
        isSigningIn = true
        defer { isSigningIn = false }
        for attempt in 0..<Self.signInAttempts {
            if attempt > 0 {
                try? await Task.sleep(for: retryDelay)
                refresh(models: models)
                guard !Task.isCancelled, selected == .preview else { return }
            }
            log.record("sign-in attempt \(attempt + 1)/\(Self.signInAttempts) as \(configuration.email)")
            let failure = await signIn(models: models, configuration: configuration)
            log.record("sign-in attempt \(attempt + 1) ended: \(failure.map { "failed \($0)" } ?? "no failure")")
            guard failure == .unavailable else { return }
        }
    }

    /// One sign-in; returns why it failed when the server could not be reached, which is worth another try, and `nil`
    /// otherwise. The login model stays alive until the sign-in ends: releasing it closes the Kotlin ViewModel's work.
    private func signIn(models: any ScreenModelFactory, configuration: PreviewConfiguration) async -> FailureKind? {
        let login = models.makeLogin()
        login.send(.signIn(email: configuration.email, password: configuration.password))
        var sawSigningIn = false
        var isCurrentState = true
        for await state in login.states() {
            log.record("login state: \(state)")
            // The first state is the one the model had before the sign-in, not its outcome.
            defer { isCurrentState = false }
            if case .signingIn = state { sawSigningIn = true; continue }
            if isCurrentState { continue }
            if case .failed(let kind) = state { return kind }
            if sawSigningIn { return nil }
        }
        return nil
    }

    // MARK: - Probe
    /// `configuration` with the address that answers, probed off the main thread.
    nonisolated static func reaching(_ configuration: PreviewConfiguration) async -> PreviewConfiguration {
        await Task.detached { PreviewConfiguration.reachable ?? configuration }.value
    }

    nonisolated static func healthz(serverURL: String) async -> Bool {
        guard let url = URL(string: serverURL + "/healthz") else { return false }
        var request = URLRequest(url: url)
        request.timeoutInterval = 4
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return (response as? HTTPURLResponse)?.statusCode == 200
    }
}
