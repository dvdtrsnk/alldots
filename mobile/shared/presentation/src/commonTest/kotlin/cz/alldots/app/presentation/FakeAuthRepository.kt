package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppleSignInCredential
import cz.alldots.app.domain.AppleSignInStart
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.ExternalSignInOutcome
import cz.alldots.app.domain.ExternalSignInProvider
import cz.alldots.app.domain.ExternalSignInStart
import cz.alldots.app.domain.PasswordResetOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Session
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SessionUser
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

val testSession = Session("https://s.example", SessionUser("u1", "a@b.cz", "cs", "member"), signIn = "first")

/**
 * Scripted auth: [signInAnswer] is what [signIn] returns and [passwordResetAnswer] what [resetPassword] returns, once
 * [gate] (if set) is completed; with [passwordResetError] set, [resetPassword] throws it instead. The provider starts
 * answer [externalStartAnswer] and [appleStartAnswer] after [gate] (or throw [startError]); their finishes answer
 * [finishAnswer] once [finishGate] (if set) is completed, signing in on a [ExternalSignInOutcome.SignedIn]. A sign-out
 * waits for [signOutGate] (if set) before it signs out.
 */
class FakeAuthRepository(
    initial: SessionStatus = SessionStatus.Restoring,
    var restoreTo: SessionStatus = SessionStatus.SignedOut,
    var signInAnswer: RepositoryResult<Session> = RepositoryResult.Content(testSession),
    var resetAnswer: RepositoryResult<Unit> = RepositoryResult.Content(Unit),
    var passwordResetAnswer: RepositoryResult<PasswordResetOutcome> =
        RepositoryResult.Content(PasswordResetOutcome.Done),
    var gate: CompletableDeferred<Unit>? = null,
    var passwordResetError: Exception? = null,
    var externalStartAnswer: RepositoryResult<ExternalSignInStart> =
        RepositoryResult.Content(ExternalSignInStart("https://s.example", "https://provider.example/authorize", "v")),
    var appleStartAnswer: RepositoryResult<AppleSignInStart> =
        RepositoryResult.Content(AppleSignInStart("https://s.example", "state", "nonce", "v")),
    var finishAnswer: RepositoryResult<ExternalSignInOutcome> =
        RepositoryResult.Content(ExternalSignInOutcome.SignedIn(testSession)),
    var finishGate: CompletableDeferred<Unit>? = null,
    var startError: Exception? = null,
    var signOutGate: CompletableDeferred<Unit>? = null,
) : AuthRepository {
    private val mutableStatus = MutableStateFlow(initial)
    override val status: StateFlow<SessionStatus> = mutableStatus

    val signIns = mutableListOf<Triple<String, String, String>>()
    val resets = mutableListOf<Pair<String, String>>()
    val passwordResets = mutableListOf<Triple<String, String, String>>()
    val externalStarts = mutableListOf<Pair<String, ExternalSignInProvider>>()
    val externalFinishes = mutableListOf<Pair<ExternalSignInStart, String>>()
    val appleStarts = mutableListOf<String>()
    val appleFinishes = mutableListOf<Pair<AppleSignInStart, AppleSignInCredential>>()
    var restores = 0
        private set
    var signOuts = 0
        private set

    override suspend fun restore() {
        restores += 1
        mutableStatus.value = restoreTo
    }

    override suspend fun signIn(serverUrl: String, email: String, password: String): RepositoryResult<Session> {
        signIns += Triple(serverUrl, email, password)
        gate?.await()
        val answer = signInAnswer
        if (answer is RepositoryResult.Content) mutableStatus.value = SessionStatus.SignedIn(answer.value)
        return answer
    }

    override suspend fun startExternalSignIn(
        serverUrl: String,
        provider: ExternalSignInProvider,
    ): RepositoryResult<ExternalSignInStart> {
        externalStarts += serverUrl to provider
        gate?.await()
        startError?.let { throw it }
        return externalStartAnswer
    }

    override suspend fun finishExternalSignIn(
        start: ExternalSignInStart,
        callbackUrl: String,
    ): RepositoryResult<ExternalSignInOutcome> {
        externalFinishes += start to callbackUrl
        return finished()
    }

    override suspend fun startAppleSignIn(serverUrl: String): RepositoryResult<AppleSignInStart> {
        appleStarts += serverUrl
        gate?.await()
        startError?.let { throw it }
        return appleStartAnswer
    }

    override suspend fun finishAppleSignIn(
        start: AppleSignInStart,
        credential: AppleSignInCredential,
    ): RepositoryResult<ExternalSignInOutcome> {
        appleFinishes += start to credential
        return finished()
    }

    private suspend fun finished(): RepositoryResult<ExternalSignInOutcome> {
        finishGate?.await()
        val answer = finishAnswer
        val signedIn = (answer as? RepositoryResult.Content)?.value as? ExternalSignInOutcome.SignedIn
        if (signedIn != null) mutableStatus.value = SessionStatus.SignedIn(signedIn.session)
        return answer
    }

    override suspend fun requestPasswordReset(serverUrl: String, email: String): RepositoryResult<Unit> {
        resets += serverUrl to email
        return resetAnswer
    }

    override suspend fun resetPassword(
        serverUrl: String,
        token: String,
        newPassword: String,
    ): RepositoryResult<PasswordResetOutcome> {
        passwordResets += Triple(serverUrl, token, newPassword)
        gate?.await()
        passwordResetError?.let { throw it }
        return passwordResetAnswer
    }

    override suspend fun signOut() {
        signOutGate?.await()
        signOuts += 1
        mutableStatus.value = SessionStatus.SignedOut
    }
}

val unauthorized = RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
