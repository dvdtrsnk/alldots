import CoreKit
import Foundation

/// What a preview build does around its thread's preview backend: it checks that the backend answers, goes back to the
/// normal deployment when it does not, signs the preview user in whenever the sign-in form shows while the preview is
/// the chosen deployment, and tells which deployment the app uses. A normal build has no `PreviewConfiguration`, and
/// every method returns at once.
@MainActor
final class PreviewSupport: ObservableObject {

    // MARK: - Published Properties
    /// The deployment the app signs in to, as last read; `nil` until the first read.
    @Published private(set) var selected: ServerEnvironment?
    /// What the preview's own sign-in is doing or why it ended, shown under the banner so that a failure is visible:
    /// that sign-in runs on a model of its own, whose failure no form shows.
    @Published private(set) var signInStatus: String?
    /// Whether the person was told that the app went back to production; the alert sets it to false when closed.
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

    // MARK: - Init
    init(
        configuration: PreviewConfiguration? = .current,
        answers: @escaping @Sendable (String) async -> Bool = PreviewSupport.healthz,
        reaching: @escaping @Sendable (PreviewConfiguration) async -> PreviewConfiguration = PreviewSupport.reaching,
        retryDelay: Duration = .seconds(2),
        log: PreviewLog = PreviewLog()
    ) {
        self.log = log
        self.configuration = configuration
        self.answers = answers
        self.reaching = reaching
        self.retryDelay = retryDelay
    }

    // MARK: - Derived
    /// The text of the banner, while the preview is the chosen deployment.
    var bannerText: String? {
        selected == .preview ? configuration?.bannerText : nil
    }

    // MARK: - Start
    /// Once per scene: when the preview is the chosen deployment and does not answer twice in a row, goes back to
    /// production. A short outage of the phone's network is no reason to give up, so the second try waits a moment.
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
            return
        }
        log.record("preview backend did not answer twice; going back to production")
        environment.send(.select(.production))
        for await state in environment.states() where state.selected == .production && !state.isSwitching { break }
        selected = .production
        showsFallbackNotice = true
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
            signInStatus = "sign-in \(attempt + 1)/\(Self.signInAttempts) → \(configuration.serverURL)"
            log.record("sign-in attempt \(attempt + 1)/\(Self.signInAttempts) as \(configuration.email)")
            let failure = await signIn(models: models, configuration: configuration)
            log.record("sign-in attempt \(attempt + 1) ended: \(failure.map { "failed \($0)" } ?? "no failure")")
            guard failure == .unavailable else {
                signInStatus = failure.map { "sign-in failed: \($0)" }
                return
            }
            signInStatus = "server unreachable (\(attempt + 1)/\(Self.signInAttempts)) → \(configuration.serverURL)"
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
