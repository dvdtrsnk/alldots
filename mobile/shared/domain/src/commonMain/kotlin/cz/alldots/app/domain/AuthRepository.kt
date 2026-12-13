package cz.alldots.app.domain

import kotlinx.coroutines.flow.StateFlow

/** The session of this device and the calls that change it. */
interface AuthRepository {
    /** The current session status; every change of it is published here. */
    val status: StateFlow<SessionStatus>

    /**
     * Checks the stored session against the server; ends in [SessionStatus.SignedIn] (confirmed, or kept from the
     * person stored on this device when the server cannot be reached), [SessionStatus.SignedOut] (none stored, or the
     * server refused it) or [SessionStatus.Unreachable] (the server cannot be reached and no person is kept for it).
     */
    suspend fun restore()

    /** Signs in with a password. A refusal is [cz.alldots.app.core.FailureKind.UNAUTHORIZED]. */
    suspend fun signIn(serverUrl: String, email: String, password: String): RepositoryResult<Session>

    /**
     * Starts a browser sign-in with [provider] at [serverUrl] for this device's platform. A provider the server has
     * not set up is [cz.alldots.app.core.FailureKind.UNAVAILABLE].
     */
    suspend fun startExternalSignIn(
        serverUrl: String,
        provider: ExternalSignInProvider,
    ): RepositoryResult<ExternalSignInStart>

    /**
     * Finishes [start] with [callbackUrl], the `alldots://sign-in` address the browser returned to: a one-time code is
     * exchanged with the start's verifier for a session, which this device then keeps; an `error` is the refusal it
     * names. An address that is not `alldots://sign-in`, or carries neither, is
     * [cz.alldots.app.core.FailureKind.INVALID_DATA] and sends nothing.
     */
    suspend fun finishExternalSignIn(
        start: ExternalSignInStart,
        callbackUrl: String,
    ): RepositoryResult<ExternalSignInOutcome>

    /** Starts a Sign in with Apple at [serverUrl] for the app's own sheet; one not set up there is `UNAVAILABLE`. */
    suspend fun startAppleSignIn(serverUrl: String): RepositoryResult<AppleSignInStart>

    /** Sends what Apple's sheet answered for [start]; a session it signs in is kept on this device. */
    suspend fun finishAppleSignIn(
        start: AppleSignInStart,
        credential: AppleSignInCredential,
    ): RepositoryResult<ExternalSignInOutcome>

    /** Asks the server to send a reset link to [email]; the answer never says whether the address is known. */
    suspend fun requestPasswordReset(serverUrl: String, email: String): RepositoryResult<Unit>

    /**
     * Sets [newPassword] with the [token] of a reset link at [serverUrl]. A refusal the server names is a
     * [PasswordResetOutcome.Refused]; every other failure is its [cz.alldots.app.core.FailureKind]. No session is
     * created: the person signs in afterwards.
     */
    suspend fun resetPassword(
        serverUrl: String,
        token: String,
        newPassword: String,
    ): RepositoryResult<PasswordResetOutcome>

    /** Ends the session on the server where possible and always forgets it on this device. */
    suspend fun signOut()
}
