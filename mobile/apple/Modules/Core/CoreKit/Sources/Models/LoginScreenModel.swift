import Foundation

/// An identity provider the sign-in screen offers next to the password.
public enum LoginProvider: Equatable, Sendable, CaseIterable {

    case apple
    case google
    case microsoft
}

/// Why a sign-in with a provider failed: `.notLinked` the identity belongs to no account yet, `.unavailable` the server
/// could not start it (unreachable, or the provider is not set up there), `.failed` anything else.
public enum ProviderSignInFailure: Equatable, Sendable, CaseIterable {

    case notLinked
    case unavailable
    case failed
}

public enum LoginState: Equatable, Sendable {

    case editing(resetRequested: Bool)
    /// A sign-in runs: with the password when `provider` is `nil`, otherwise with that provider.
    case signingIn(provider: LoginProvider?)
    /// `.rejected` is an incomplete form, `.unauthorized` refused credentials, `.unavailable` an unreachable server.
    case failed(FailureKind?)
    /// A sign-in with `provider` failed.
    case providerFailed(LoginProvider, ProviderSignInFailure)
}

public enum LoginAction: Equatable, Sendable {

    /// Signs in at the chosen deployment. With `email` exactly `0000` nothing is sent and nothing shown: the tenth such
    /// sign-in in a row opens the debug menu instead (`LoginEffect.openDebugMenu`).
    case signIn(email: String, password: String)
    case forgotPassword(email: String)
    /// The password changed: an earlier failure or reset notice no longer applies.
    case edited
    /// The e-mail changed to `email`: as `edited`, and any other value than the debug code starts the count over.
    case emailEdited(String)
    /// Signs in at the chosen deployment with `provider` instead of a password.
    case signInWith(LoginProvider)
    /// The browser of a Google or Microsoft sign-in came back to `alldots://sign-in` at `callbackUrl`.
    case browserReturned(callbackUrl: String)
    /// Apple's sheet authorized the app; Apple gives the name only the first time.
    case appleAuthorized(identityToken: String, authorizationCode: String, givenName: String?, familyName: String?)
    /// The person closed the browser or Apple's sheet before it finished.
    case providerCancelled
    /// The browser or Apple's sheet could not be shown, or ended in an error of its own.
    case providerFailed
}

public enum LoginEffect: Equatable, Sendable {

    /// Shows `url`, the provider's page, in a browser session that ends at `alldots://sign-in`; the screen reports how
    /// it ended with `browserReturned`, `providerCancelled` or `providerFailed`.
    case openBrowser(url: String)
    /// Shows Apple's Sign in with Apple sheet with `nonce`; the screen reports how it ended with `appleAuthorized`,
    /// `providerCancelled` or `providerFailed`.
    case askApple(nonce: String)
    /// Opens the debug menu, where the deployment the app signs in to is chosen.
    case openDebugMenu
}

public typealias LoginScreenModel = ScreenModel<LoginState, LoginAction, LoginEffect>

/// Login screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedLoginScreenModel = ScriptedScreenModel<LoginState, LoginAction, LoginEffect>
