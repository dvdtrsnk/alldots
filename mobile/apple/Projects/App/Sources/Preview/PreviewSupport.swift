import CoreKit
import Foundation

/// What a preview build does around its thread's preview backend: it checks that the backend answers, goes back to the
/// normal deployment when it does not, signs the preview user in, and tells which backend the app uses. A normal build
/// has no `PreviewConfiguration`, and every method returns at once.
@MainActor
final class PreviewSupport: ObservableObject {

    // MARK: - Types
    /// Which backend the app talks to, as far as this build's preview is concerned.
    enum Backend: Equatable {
        /// The person chose another deployment, or the check has not finished.
        case other
        case preview
        /// The preview did not answer, so the app went back to production.
        case fellBack
    }

    // MARK: - Published Properties
    @Published private(set) var backend = Backend.other
    /// Whether the person was told that the app went back to production; the alert sets it to false when closed.
    @Published var showsFallbackNotice = false

    // MARK: - Properties
    let configuration: PreviewConfiguration?
    private let answers: @Sendable (String) async -> Bool
    private var starting: Task<Void, Never>?
    private var signedInOnce = false

    // MARK: - Init
    init(
        configuration: PreviewConfiguration? = .current,
        answers: @escaping @Sendable (String) async -> Bool = PreviewSupport.healthz
    ) {
        self.configuration = configuration
        self.answers = answers
    }

    // MARK: - Derived
    /// The text of the banner, while the app uses the preview backend.
    var bannerText: String? {
        backend == .preview ? configuration?.bannerText : nil
    }

    // MARK: - Start
    /// Decides once per scene which backend the app uses: the preview when it is chosen and answers, production when it
    /// is chosen and does not answer twice in a row. A short outage of the phone's network is no reason to give up, so
    /// the second try waits a moment.
    func start(models: any ScreenModelFactory) async {
        guard configuration != nil else { return }
        if starting == nil {
            starting = Task { await resolve(models) }
        }
        await starting?.value
    }

    private func resolve(_ models: any ScreenModelFactory) async {
        guard let configuration else { return }
        let environment = models.makeServerEnvironment()
        guard environment.state.selected == .preview else { return }
        if await reachable(configuration.serverURL) {
            backend = .preview
            return
        }
        environment.send(.select(.production))
        for await state in environment.states() where state.selected == .production && !state.isSwitching { break }
        backend = .fellBack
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
    /// Signs the preview user in, once per launch and only while the app uses the preview backend. The preview user is
    /// created with the preview's database and exists nowhere else; the sign-in is the ordinary one, so a refused
    /// sign-in shows on the form as any other.
    func signInIfNeeded(models: any ScreenModelFactory) async {
        guard let configuration, !signedInOnce else { return }
        await start(models: models)
        guard backend == .preview else { return }
        signedInOnce = true
        let login = models.makeLogin()
        login.send(.signIn(email: configuration.email, password: configuration.password))
        // The model must stay alive until the sign-in ends: releasing it closes the Kotlin ViewModel and its work.
        var sawSigningIn = false
        for await state in login.states() {
            if case .signingIn = state { sawSigningIn = true; continue }
            if sawSigningIn { break }
        }
    }

    // MARK: - Probe
    nonisolated static func healthz(serverURL: String) async -> Bool {
        guard let url = URL(string: serverURL + "/healthz") else { return false }
        var request = URLRequest(url: url)
        request.timeoutInterval = 4
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return (response as? HTTPURLResponse)?.statusCode == 200
    }
}
