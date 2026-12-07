@preconcurrency internal import SharedSDK

/// The Kotlin `LoginViewModel` as a `LoginScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedLoginScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.LoginViewModel
    private let effectQueue: EffectQueue<LoginEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.LoginViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedLoginScreenModel: ScreenModel {

    var state: LoginState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<LoginState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<LoginEffect> {
        effectQueue.stream()
    }

    func send(_ action: LoginAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedLoginScreenModel {

    static func state(_ state: SharedSDK.LoginState) -> LoginState {
        switch state.phase {
        case .editing: .editing(resetRequested: state.resetRequested)
        case .signingIn: .signingIn(provider: state.provider.map(Self.provider))
        case .failed:
            if let provider = state.provider {
                .providerFailed(Self.provider(provider), state.providerFailure.map(Self.failure) ?? .failed)
            } else {
                .failed(state.failure.map(FailureKind.init))
            }
        }
    }

    static func action(_ action: LoginAction) -> any SharedSDK.LoginAction {
        switch action {
        case .signIn(let server, let email, let password):
            SharedSDK.LoginActionSignIn(server: server, email: email, password: password)
        case .forgotPassword(let server, let email):
            SharedSDK.LoginActionForgotPassword(server: server, email: email)
        case .edited: SharedSDK.LoginActionEdited.shared
        case .signInWith(let server, let provider):
            SharedSDK.LoginActionSignInWith(server: server, provider: Self.sharedProvider(provider))
        case .browserReturned(let callbackUrl): SharedSDK.LoginActionBrowserReturned(callbackUrl: callbackUrl)
        case .appleAuthorized(let identityToken, let authorizationCode, let givenName, let familyName):
            SharedSDK.LoginActionAppleAuthorized(
                identityToken: identityToken,
                authorizationCode: authorizationCode,
                givenName: givenName,
                familyName: familyName
            )
        case .providerCancelled: SharedSDK.LoginActionProviderCancelled.shared
        case .providerFailed: SharedSDK.LoginActionProviderFailed.shared
        }
    }

    static func effect(_ effect: any SharedSDK.LoginEffect) -> LoginEffect {
        switch onEnum(of: effect) {
        case .openBrowser(let open): .openBrowser(url: open.url)
        case .askApple(let ask): .askApple(nonce: ask.nonce)
        }
    }

    private static func provider(_ provider: SharedSDK.LoginProvider) -> LoginProvider {
        switch provider {
        case .apple: .apple
        case .google: .google
        case .microsoft: .microsoft
        }
    }

    private static func sharedProvider(_ provider: LoginProvider) -> SharedSDK.LoginProvider {
        switch provider {
        case .apple: .apple
        case .google: .google
        case .microsoft: .microsoft
        }
    }

    private static func failure(_ failure: SharedSDK.ProviderSignInFailure) -> ProviderSignInFailure {
        switch failure {
        case .noServer: .noServer
        case .notLinked: .notLinked
        case .unavailable: .unavailable
        case .failed: .failed
        }
    }
}
