package cz.alldots.app.domain

/** An identity provider a person can sign in with; the wire value is [wireName]. */
enum class ExternalSignInProvider(val wireName: String) {
    GOOGLE("google"),
    MICROSOFT("microsoft"),
    APPLE("apple"),
}

/**
 * A sign-in the server started in a browser at [serverUrl]: the app shows [authorizeUrl], and the browser returns to
 * `alldots://sign-in`. [verifier] is the secret whose S256 challenge the start sent; only this app holds it, so the
 * one-time code the browser brings back is useless to any other app that claims the scheme.
 */
data class ExternalSignInStart(val serverUrl: String, val authorizeUrl: String, val verifier: String)

/**
 * A Sign in with Apple the server started for the app's own sheet at [serverUrl]: the sheet is given [nonce], which
 * the identity token must carry, and the token is sent back with [state] and [verifier].
 */
data class AppleSignInStart(val serverUrl: String, val state: String, val nonce: String, val verifier: String)

/**
 * What Apple's sheet answered: the signed [identityToken], the one-time [authorizationCode], and the name the person
 * shared, which Apple gives only on the first authorization of the app.
 */
data class AppleSignInCredential(
    val identityToken: String,
    val authorizationCode: String,
    val givenName: String?,
    val familyName: String?,
)

/**
 * Why a provider sign-in that reached the provider signed nobody in: [CANCELLED] the person declined at the
 * provider, [NOT_LINKED] the identity belongs to no account (it is linked from a signed-in account first), [FAILED]
 * anything else the server refused (an expired or used code, a token that did not verify).
 */
enum class ExternalSignInRefusal { CANCELLED, NOT_LINKED, FAILED }

/** How a finished provider sign-in ended. */
sealed interface ExternalSignInOutcome {
    data class SignedIn(val session: Session) : ExternalSignInOutcome

    data class Refused(val refusal: ExternalSignInRefusal) : ExternalSignInOutcome
}
