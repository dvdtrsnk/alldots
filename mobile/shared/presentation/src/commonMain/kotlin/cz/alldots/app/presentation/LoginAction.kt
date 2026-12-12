package cz.alldots.app.presentation

sealed interface LoginAction {
    /**
     * Signs in at the chosen deployment. With [email] exactly `0000` nothing is sent and nothing shown: the tenth such
     * sign-in in a row opens the debug menu instead ([LoginEffect.OpenDebugMenu]).
     */
    data class SignIn(val email: String, val password: String) : LoginAction
    data class ForgotPassword(val email: String) : LoginAction

    /** The person changed the password: an earlier failure or reset notice no longer applies. */
    data object Edited : LoginAction

    /** The person changed the e-mail to [email]: as [Edited], and any other value than the debug code starts over. */
    data class EmailEdited(val email: String) : LoginAction

    /** Signs in at the chosen deployment with [provider] instead of a password. */
    data class SignInWith(val provider: LoginProvider) : LoginAction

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
