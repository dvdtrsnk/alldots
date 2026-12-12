import Combine
import CoreKit
import Foundation

/// Thin adapter between the login screen and its shared screen model: republishes the state, forwards intents, shows
/// the provider of a sign-in the shared ViewModel asks for, in the sheets the sign-in was started with, reporting back
/// how it ended, and asks the router for the debug menu. It owns the model; releasing it closes the shared ViewModel
/// behind the model.
@MainActor
final class LoginViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any LoginScreenModel
    private let router: any AuthRouting
    /// The sheets of the last provider sign-in that was started; the shared ViewModel asks to show one of them.
    private var providers: ProviderSignIn?
    /// The sheet shown for the waiting sign-in; it is cancelled when another one is asked for or this model goes away.
    private var shownProvider: Task<Void, Never>?

    // MARK: - Published Properties
    @Published private(set) var state: LoginState

    // MARK: - Init
    init(model: any LoginScreenModel, router: any AuthRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    deinit {
        shownProvider?.cancel()
    }

    // MARK: - Methods
    /// Applies shared state and shows the asked-for provider until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func signIn(email: String, password: String) {
        model.send(.signIn(email: email, password: password))
    }

    /// Starts a sign-in with `provider`, shown in `providers`.
    func signIn(with provider: LoginProvider, providers: ProviderSignIn) {
        self.providers = providers
        model.send(.signInWith(provider))
    }

    func forgotPassword(email: String) {
        model.send(.forgotPassword(email: email))
    }

    func emailEdited(_ email: String) {
        model.send(.emailEdited(email))
    }

    func passwordEdited() {
        model.send(.edited)
    }
}

// MARK: - Private
private extension LoginViewModel {

    func route(_ effect: LoginEffect) {
        switch effect {
        case .openBrowser(let url):
            show { [weak self] providers in
                let outcome = await providers.openBrowser(url)
                guard !Task.isCancelled else { return }
                self?.report(outcome)
            }
        case .askApple(let nonce):
            show { [weak self] providers in
                let outcome = await providers.askApple(nonce: nonce)
                guard !Task.isCancelled else { return }
                self?.report(outcome)
            }
        case .openDebugMenu:
            router.showDebugMenu()
        }
    }

    /// Shows a provider's sheet in the sheets of the last started sign-in, replacing the sheet shown before; without a
    /// started sign-in the shared ViewModel is told the provider failed.
    func show(_ sheet: @escaping @MainActor (ProviderSignIn) async -> Void) {
        guard let providers else {
            model.send(.providerFailed)
            return
        }
        shownProvider?.cancel()
        shownProvider = Task { await sheet(providers) }
    }

    func report(_ outcome: ProviderSignIn.BrowserOutcome) {
        switch outcome {
        case .returned(let callback): model.send(.browserReturned(callbackUrl: callback.absoluteString))
        case .cancelled: model.send(.providerCancelled)
        case .failed: model.send(.providerFailed)
        }
    }

    func report(_ outcome: ProviderSignIn.AppleOutcome) {
        switch outcome {
        case .authorized(let identityToken, let authorizationCode, let givenName, let familyName):
            model.send(
                .appleAuthorized(
                    identityToken: identityToken,
                    authorizationCode: authorizationCode,
                    givenName: givenName,
                    familyName: familyName
                )
            )
        case .cancelled: model.send(.providerCancelled)
        case .failed: model.send(.providerFailed)
        }
    }
}
