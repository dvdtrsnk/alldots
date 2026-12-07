package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/**
 * Signs a person in with an identity provider instead of a password. An unreadable server address is refused before
 * any request is made, and so is an empty answer of Apple's sheet.
 */
class SignInWithProvider(private val auth: AuthRepository) {
    /** Starts a browser sign-in with [provider] at the server the person typed. */
    suspend fun startInBrowser(
        serverInput: String,
        provider: ExternalSignInProvider,
    ): RepositoryResult<ExternalSignInStart> {
        val serverUrl = normalizeServerUrl(serverInput) ?: return RepositoryResult.Failure(FailureKind.REJECTED)
        return auth.startExternalSignIn(serverUrl, provider)
    }

    /** Finishes [start] with the address the browser returned to. */
    suspend fun finishInBrowser(
        start: ExternalSignInStart,
        callbackUrl: String,
    ): RepositoryResult<ExternalSignInOutcome> = auth.finishExternalSignIn(start, callbackUrl)

    /** Starts a Sign in with Apple in the app's own sheet at the server the person typed. */
    suspend fun startWithApple(serverInput: String): RepositoryResult<AppleSignInStart> {
        val serverUrl = normalizeServerUrl(serverInput) ?: return RepositoryResult.Failure(FailureKind.REJECTED)
        return auth.startAppleSignIn(serverUrl)
    }

    /** Finishes [start] with what Apple's sheet answered; a blank token or code is [FailureKind.INVALID_DATA]. */
    suspend fun finishWithApple(
        start: AppleSignInStart,
        credential: AppleSignInCredential,
    ): RepositoryResult<ExternalSignInOutcome> {
        if (credential.identityToken.isBlank() || credential.authorizationCode.isBlank()) {
            return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
        val named = credential.copy(
            givenName = credential.givenName?.trim()?.takeIf { it.isNotEmpty() },
            familyName = credential.familyName?.trim()?.takeIf { it.isNotEmpty() },
        )
        return auth.finishAppleSignIn(start, named)
    }
}
