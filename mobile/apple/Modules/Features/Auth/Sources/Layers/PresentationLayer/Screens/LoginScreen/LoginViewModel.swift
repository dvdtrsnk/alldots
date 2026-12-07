import Combine
import CoreKit
import Foundation

/// Thin adapter between the login screen and its shared screen model: republishes the state, forwards intents, and
/// shows the provider of a sign-in the shared ViewModel asks for, in the sheets the sign-in was started with, reporting
/// back how it ended. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class LoginViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any LoginScreenModel
    /// The sheets of the last provider sign-in that was started; the shared ViewModel asks to show one of them.
    private var providers: ProviderSignIn?

    // MARK: - Published Properties
    @Published private(set) var state: LoginState

    // MARK: - Init
    init(model: any LoginScreenModel) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and shows the asked-for provider until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func signIn(server: String, email: String, password: String) {
        model.send(.signIn(server: server, email: email, password: password))
    }

    /// Starts a sign-in at `server` with `provider`, shown in `providers`.
    func signIn(server: String, with provider: LoginProvider, providers: ProviderSignIn) {
        self.providers = providers
        model.send(.signInWith(server: server, provider: provider))
    }

    func forgotPassword(server: String, email: String) {
        model.send(.forgotPassword(server: server, email: email))
    }

    func edited() {
        model.send(.edited)
    }
}

// MARK: - Private
private extension LoginViewModel {

    func route(_ effect: LoginEffect) {
        guard let providers else {
            model.send(.providerFailed)
            return
        }
        switch effect {
        case .openBrowser(let url):
            Task { [weak self] in
                let outcome = await providers.openBrowser(url)
                self?.report(outcome)
            }
        case .askApple(let nonce):
            Task { [weak self] in
                let outcome = await providers.askApple(nonce: nonce)
                self?.report(outcome)
            }
        }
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
