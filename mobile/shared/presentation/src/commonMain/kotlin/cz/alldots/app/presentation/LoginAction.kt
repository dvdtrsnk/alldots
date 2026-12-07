package cz.alldots.app.presentation

sealed interface LoginAction {
    data class SignIn(val server: String, val email: String, val password: String) : LoginAction
    data class ForgotPassword(val server: String, val email: String) : LoginAction

    /** The person changed a field: an earlier failure or reset notice no longer applies. */
    data object Edited : LoginAction

    /** Signs in at [server] with [provider] instead of a password. */
    data class SignInWith(val server: String, val provider: LoginProvider) : LoginAction

    /** The browser of a Google or Microsoft sign-in came back to `alldots://sign-in` at [callbackUrl]. */
    data class BrowserReturned(val callbackUrl: String) : LoginAction

    /**
     * Apple's sheet authorized the app: its signed [identityToken], its one-time [authorizationCode], and the name the
     * person shared, which Apple gives only the first time.
     */
    data class AppleAuthorized(
        val identityToken: String,
        val authorizationCode: String,
        val givenName: String?,
        val familyName: String?,
    ) : LoginAction

    /** The person closed the browser or Apple's sheet before it finished. */
    data object ProviderCancelled : LoginAction

    /** The browser or Apple's sheet could not be shown, or ended in an error of its own. */
    data object ProviderFailed : LoginAction
}
