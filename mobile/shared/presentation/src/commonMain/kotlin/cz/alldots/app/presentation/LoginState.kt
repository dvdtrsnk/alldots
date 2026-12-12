package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class LoginPhase { EDITING, SIGNING_IN, FAILED }

/** An identity provider the sign-in screen offers next to the password. */
enum class LoginProvider { GOOGLE, MICROSOFT, APPLE }

/**
 * Why a sign-in with a provider failed: [NOT_LINKED] the identity belongs to no account yet, [UNAVAILABLE] the server
 * could not start it (unreachable, or the provider is not set up there), [FAILED] anything else.
 */
enum class ProviderSignInFailure { NOT_LINKED, UNAVAILABLE, FAILED }

/**
 * The sign-in form's outcome; the text being typed stays in the native fields and is handed over by
 * [LoginAction.SignIn]. [failure] explains a password [LoginPhase.FAILED]: [FailureKind.REJECTED] is an incomplete
 * form, [FailureKind.UNAUTHORIZED] refused credentials, [FailureKind.UNAVAILABLE] a server that could not be reached.
 * [resetRequested] is `true` once a reset link was asked for.
 *
 * [provider] is the provider of a sign-in that runs ([LoginPhase.SIGNING_IN]) or that failed ([LoginPhase.FAILED],
 * explained by [providerFailure]); it is `null` for the password.
 */
data class LoginState(
    val phase: LoginPhase = LoginPhase.EDITING,
    val failure: FailureKind? = null,
    val resetRequested: Boolean = false,
    val provider: LoginProvider? = null,
    val providerFailure: ProviderSignInFailure? = null,
)

/** What the sign-in screen asks its platform to show for a provider sign-in. */
sealed interface LoginEffect {
    /**
     * Shows [url], the provider's page, in the system's browser sheet, which ends at `alldots://sign-in`; the screen
     * reports how it ended with [LoginAction.BrowserReturned], [LoginAction.ProviderCancelled] or
     * [LoginAction.ProviderFailed].
     */
    data class OpenBrowser(val url: String) : LoginEffect

    /**
     * Shows Apple's own Sign in with Apple sheet with [nonce], asking for the name and the address; the screen reports
     * how it ended with [LoginAction.AppleAuthorized], [LoginAction.ProviderCancelled] or [LoginAction.ProviderFailed].
     */
    data class AskApple(val nonce: String) : LoginEffect

    /** Opens the debug menu, where the deployment the app signs in to is chosen. */
    data object OpenDebugMenu : LoginEffect
}
