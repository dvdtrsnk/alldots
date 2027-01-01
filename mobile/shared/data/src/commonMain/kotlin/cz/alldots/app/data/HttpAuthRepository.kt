package cz.alldots.app.data

import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AppleSignInCredential
import cz.alldots.app.domain.AppleSignInStart
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.ExternalSignInOutcome
import cz.alldots.app.domain.ExternalSignInProvider
import cz.alldots.app.domain.ExternalSignInRefusal
import cz.alldots.app.domain.ExternalSignInStart
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.PasswordResetOutcome
import cz.alldots.app.domain.PasswordResetRefusal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Session
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SessionUser
import cz.alldots.app.domain.WrittenFor
import io.ktor.http.HttpMethod
import io.ktor.http.parseUrl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

/**
 * The session of this device, kept in [storage] and checked against the server. Each window has its own repository over
 * the one stored session, so everything that compares, stores or ends it runs in [StoredSessionStep].
 *
 * [sessionEnded] runs whenever the device drops its session: on signing out, when the server refuses the stored session
 * in the answer of a call (`401`), and when a restore finds that the server no longer knows it. It runs once the session
 * is forgotten, so nothing it clears is written again for that session, and it runs to its end even when the call that
 * dropped the session is cancelled: what is kept on the device for the session (the thread lists) goes with it. A
 * sign-in of any window waits for it, so it never removes what is kept for the next session.
 *
 * A refusal ends only the session its request went out with ([refused]). One that is not stored any more ends nothing
 * on the device; a window that still shows it is signed out and then reads, in [scope], what is stored now. Without
 * [endsRefusedSession] no refusal of a call ends or shows anything: it is only the answer of the call.
 *
 * [endingSession] runs on signing out only, after [sessionEnded] and before the server ends the session, with calls
 * that still carry it: what belongs to the session on the server (the push subscription of this device) is ended
 * there first. It and the logout request run to their end even when the call that signed out is cancelled, because
 * the token exists only in that call.
 *
 * [changes] and [offline] are those of [api]: the window's change events and the offline layer its reads of the
 * offline set go through, if the device keeps any. With [offline], the person of every session the server confirms
 * (a restore it answered, a sign-in) is kept on the device, and a restore reports the session signed in with the
 * person kept for it before the server answers, so the app opens at once and without a connection; the answer then
 * signs the device out (a refused session) or confirms the person. Without a kept person the restore waits for the
 * answer, and one that does not come reports [SessionStatus.Unreachable].
 * An answer counts only while the session it was asked for is still the stored one: after a sign-out it neither
 * changes the status, nor keeps a person, nor ends the session of the next sign-in.
 */
@Suppress("TooManyFunctions") // The one owner of the device's session: each way into and out of it is a function.
class HttpAuthRepository(
    private val client: ApiClient,
    private val storage: SessionStorage,
    private val device: DeviceInfo,
    private val sessionEnded: suspend () -> Unit = {},
    private val endingSession: suspend (AuthenticatedApi) -> Unit = {},
    changes: ItemChanges = ItemChanges(),
    private val offline: OfflineLayer? = null,
    private val endsRefusedSession: Boolean = true,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
) : AuthRepository {
    private val mutableStatus = MutableStateFlow<SessionStatus>(SessionStatus.Restoring)
    override val status: StateFlow<SessionStatus> = mutableStatus.asStateFlow()

    /** The session [status] tells of, `null` while it tells of none; changed with it, in [StoredSessionStep]. */
    private var shown: StoredSession? = null

    /** The calls of the signed-in person. */
    val api = AuthenticatedApi(client, storage, changes, offline) { session ->
        if (endsRefusedSession) refused(session)
    }

    override suspend fun restore() {
        val asked = StoredSessionStep.run { opened() } ?: return
        val stored = asked.session
        val response = client.send(stored.serverUrl, HttpMethod.Get, AuthenticatedApi.SESSION_PATH, stored.token)
        val readsAgain = StoredSessionStep.run {
            if (storage.load() == stored) settle(asked, response)
            // A sign-out of this window has changed the status already. One of another window, which has a status of
            // its own over the same stored session, has not: this window then reads what is stored now, or it would go
            // on waiting, or showing the person of the session that ended.
            storage.load() != stored && mutableStatus.value == asked.status
        }
        if (readsAgain) restore()
    }

    /** What a restore asks the server about: [session], with what [keptSession] and [status] told as it began. */
    private class Asked(val session: StoredSession, val kept: SessionStatus, val status: SessionStatus)

    /**
     * Begins a restore: `null` when nothing is stored, as the window is signed out then. With a person kept for the
     * stored session the app opens at once, signed in as that person; the server's answer follows and decides.
     */
    private suspend fun opened(): Asked? {
        val stored = storage.load()
        if (stored == null) {
            show(null, SessionStatus.SignedOut)
            return null
        }
        val kept = keptSession(stored)
        if (kept is SessionStatus.SignedIn) show(stored, kept)
        return Asked(stored, kept, mutableStatus.value)
    }

    /** Applies the server's [response] about the session of [asked], which is still the stored one. */
    private suspend fun settle(asked: Asked, response: ApiResponse) {
        val stored = asked.session
        offline?.observed(response)
        when (response) {
            is ApiResponse.Success -> {
                val restored = response.readSession(stored)
                if (restored is SessionStatus.SignedIn) keepPerson(stored, restored.session)
                // An answer that does not read as a session leaves an app already open as it is.
                show(stored, if (restored is SessionStatus.SignedIn) restored else asked.kept)
            }
            is ApiResponse.Failure -> when (response.kind) {
                FailureKind.UNAVAILABLE -> show(stored, keptSession(stored))
                FailureKind.UNAUTHORIZED, FailureKind.NOT_FOUND, FailureKind.REJECTED, FailureKind.INVALID_DATA ->
                    forget()
            }
        }
    }

    /** Publishes [status], which tells of [session]. */
    private fun show(session: StoredSession?, status: SessionStatus) {
        shown = session
        mutableStatus.value = status
    }

    /**
     * The server refused [session], with which a request of this window went out. The device drops it while it is the
     * stored one. When it is not, but this window still shows it, as after a sign-out in another window, the window is
     * signed out and then reads what is stored now; the refused call neither waits for that nor ends it. Any other
     * refusal changes nothing.
     */
    private suspend fun refused(session: StoredSession) = StoredSessionStep.run<Unit> {
        when (session) {
            storage.load() -> forget()
            shown -> {
                show(null, SessionStatus.SignedOut)
                // Its own first step waits for this one to end.
                scope.launch { restore() }
            }
        }
    }

    override suspend fun signIn(serverUrl: String, email: String, password: String): RepositoryResult<Session> {
        val request = LoginRequest(
            email = email,
            password = password,
            platform = device.platform.wireName,
            deviceId = device.deviceId,
            deviceName = device.deviceName,
            deviceKind = device.deviceKind,
            osVersion = device.osVersion,
            appVersion = device.appVersion,
        )
        val response = client.send(serverUrl, HttpMethod.Post, LOGIN_PATH, body = ApiJson.encodeToString(request))
        return when (val login = response.decode<LoginResponse>()) {
            is RepositoryResult.Failure -> RepositoryResult.Failure(login.kind.forSignIn())
            is RepositoryResult.Content -> RepositoryResult.Content(establish(serverUrl, login.value))
        }
    }

    override suspend fun startExternalSignIn(
        serverUrl: String,
        provider: ExternalSignInProvider,
    ): RepositoryResult<ExternalSignInStart> {
        val verifier = newHandoffVerifier()
        val request = ExternalSignInStartRequest(
            purpose = SIGN_IN_PURPOSE,
            platform = device.platform.wireName,
            provider = provider.wireName,
            handoffChallenge = handoffChallenge(verifier),
        )
        val response = client.send(serverUrl, HttpMethod.Post, START_PATH, body = ApiJson.encodeToString(request))
            .unavailableProvider()
        return when (val started = response.decode<ExternalSignInStartResponse>()) {
            is RepositoryResult.Failure -> started
            is RepositoryResult.Content ->
                RepositoryResult.Content(ExternalSignInStart(serverUrl, started.value.authorizeUrl, verifier))
        }
    }

    override suspend fun finishExternalSignIn(
        start: ExternalSignInStart,
        callbackUrl: String,
    ): RepositoryResult<ExternalSignInOutcome> {
        val parameters = parseUrl(callbackUrl)
            ?.takeIf { it.protocol.name == APP_CALLBACK_SCHEME && it.host == APP_SIGN_IN_HOST }
            ?.parameters
        val handoff = parameters?.get("handoff")?.takeIf { it.isNotEmpty() }
        val error = parameters?.get("error")?.takeIf { it.isNotEmpty() }
        return when {
            handoff != null -> exchangeHandoff(start, handoff)
            error != null -> RepositoryResult.Content(ExternalSignInOutcome.Refused(refusalOf(error)))
            else -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun startAppleSignIn(serverUrl: String): RepositoryResult<AppleSignInStart> {
        val verifier = newHandoffVerifier()
        val request = ExternalSignInStartRequest(
            purpose = SIGN_IN_PURPOSE,
            platform = device.platform.wireName,
            provider = ExternalSignInProvider.APPLE.wireName,
            handoffChallenge = handoffChallenge(verifier),
            flow = NATIVE_FLOW,
        )
        val response = client.send(serverUrl, HttpMethod.Post, START_PATH, body = ApiJson.encodeToString(request))
            .unavailableProvider()
        return when (val started = response.decode<AppleSignInStartResponse>()) {
            is RepositoryResult.Failure -> started
            is RepositoryResult.Content -> RepositoryResult.Content(
                AppleSignInStart(serverUrl, started.value.state, started.value.nonce, verifier),
            )
        }
    }

    override suspend fun finishAppleSignIn(
        start: AppleSignInStart,
        credential: AppleSignInCredential,
    ): RepositoryResult<ExternalSignInOutcome> {
        val fullName = AppleFullNameDto(credential.givenName, credential.familyName)
            .takeIf { it.givenName != null || it.familyName != null }
        val request = AppleNativeSignInRequest(
            state = start.state,
            identityToken = credential.identityToken,
            authorizationCode = credential.authorizationCode,
            handoffVerifier = start.verifier,
            platform = device.platform.wireName,
            deviceId = device.deviceId,
            deviceName = device.deviceName,
            deviceKind = device.deviceKind,
            osVersion = device.osVersion,
            appVersion = device.appVersion,
            fullName = fullName,
        )
        val response = client.send(
            start.serverUrl,
            HttpMethod.Post,
            APPLE_NATIVE_PATH,
            body = ApiJson.encodeToString(request),
        )
        // A refusal is a `400` naming its code; any other failure stays its kind.
        val refusal = (response as? ApiResponse.Failure)
            ?.takeIf { it.status == HTTP_BAD_REQUEST }
            ?.errorCode()
            ?.takeIf { it.startsWith(EXTERNAL_CODE_PREFIX) }
        if (refusal != null) return RepositoryResult.Content(ExternalSignInOutcome.Refused(refusalOf(refusal)))
        return signedIn(start.serverUrl, response)
    }

    override suspend fun requestPasswordReset(serverUrl: String, email: String): RepositoryResult<Unit> =
        client.send(
            serverUrl,
            HttpMethod.Post,
            RESET_PATH,
            body = ApiJson.encodeToString(PasswordResetRequest(email)),
        ).ignoreBody()

    override suspend fun resetPassword(
        serverUrl: String,
        token: String,
        newPassword: String,
    ): RepositoryResult<PasswordResetOutcome> {
        val body = ApiJson.encodeToString(PasswordResetConsumeRequest(token, newPassword))
        return when (val response = client.send(serverUrl, HttpMethod.Post, CONSUME_PATH, body = body)) {
            is ApiResponse.Success -> RepositoryResult.Content(PasswordResetOutcome.Done)
            is ApiResponse.Failure -> response.resetRefusal()
                ?.let { RepositoryResult.Content(PasswordResetOutcome.Refused(it)) }
                ?: RepositoryResult.Failure(response.kind)
        }
    }

    override suspend fun signOut() {
        val stored = StoredSessionStep.run { storage.load().also { forget() } } ?: return
        // The work that asked may belong to another account: these requests belong to the session that ends.
        withContext(NonCancellable + WrittenFor(accountKey(stored))) {
            val ending = InMemorySessionStorage().apply { save(stored) }
            endingSession(AuthenticatedApi(client, ending, onSessionRejected = {}))
            client.send(stored.serverUrl, HttpMethod.Post, LOGOUT_PATH, stored.token)
        }
    }

    /** Exchanges the one-time [handoff] with [start]'s verifier; the server refuses every unusable code with `401`. */
    private suspend fun exchangeHandoff(
        start: ExternalSignInStart,
        handoff: String,
    ): RepositoryResult<ExternalSignInOutcome> {
        val request = ExternalSignInHandoffRequest(
            handoff = handoff,
            handoffVerifier = start.verifier,
            platform = device.platform.wireName,
            deviceId = device.deviceId,
            deviceName = device.deviceName,
            deviceKind = device.deviceKind,
            osVersion = device.osVersion,
            appVersion = device.appVersion,
        )
        val body = ApiJson.encodeToString(request)
        val response = client.send(start.serverUrl, HttpMethod.Post, HANDOFF_PATH, body = body)
        if ((response as? ApiResponse.Failure)?.kind == FailureKind.UNAUTHORIZED) {
            return RepositoryResult.Content(ExternalSignInOutcome.Refused(ExternalSignInRefusal.FAILED))
        }
        return signedIn(start.serverUrl, response)
    }

    /** Keeps the session of a `{ token, user }` answer, as a password login does. */
    private suspend fun signedIn(serverUrl: String, response: ApiResponse): RepositoryResult<ExternalSignInOutcome> =
        when (val login = response.decode<LoginResponse>()) {
            is RepositoryResult.Failure -> login
            is RepositoryResult.Content ->
                RepositoryResult.Content(ExternalSignInOutcome.SignedIn(establish(serverUrl, login.value)))
        }

    /** Stores the token of [login], keeps its person and publishes the session as signed in. */
    private suspend fun establish(serverUrl: String, login: LoginResponse): Session = StoredSessionStep.run {
        val stored = StoredSession(serverUrl, login.token)
        storage.save(stored)
        val session = stored.ofPerson(login.user.toDomain())
        keepPerson(stored, session)
        show(stored, SessionStatus.SignedIn(session))
        session
    }

    private suspend fun keepPerson(stored: StoredSession, session: Session) {
        offline?.store?.people?.keep(accountKey(stored), session.user)
    }

    /** The session signed in with the person kept for [stored], or unreachable when none is kept. */
    private suspend fun keptSession(stored: StoredSession): SessionStatus =
        offline?.store?.people?.person(accountKey(stored))
            ?.let { person -> SessionStatus.SignedIn(stored.ofPerson(person)) }
            ?: SessionStatus.Unreachable(stored.serverUrl)

    /** Empties the stored session, in the step of the caller, which decided that it ends. */
    private suspend fun forget() {
        storage.save(null)
        show(null, SessionStatus.SignedOut)
        sessionEnded()
    }

    private fun ApiResponse.Success.readSession(stored: StoredSession): SessionStatus =
        when (val read = decode<SessionResponse>()) {
            is RepositoryResult.Content -> SessionStatus.SignedIn(stored.ofPerson(read.value.user.toDomain()))
            is RepositoryResult.Failure -> SessionStatus.Unreachable(stored.serverUrl)
        }

    /** A refused password is `401`; a `400` here means a malformed form, which the use case already ruled out. */
    private fun FailureKind.forSignIn(): FailureKind =
        if (this == FailureKind.REJECTED) FailureKind.UNAUTHORIZED else this

    /**
     * The refusal a `400` of `password-reset/consume` names: one of the three token codes, or a `validation_failed`
     * of the new password (too short). Any other answer is `null` and stays its [FailureKind].
     */
    private fun ApiResponse.Failure.resetRefusal(): PasswordResetRefusal? {
        val error = body?.takeIf { status == HTTP_BAD_REQUEST }?.let(::readResetError) ?: return null
        return when (error.code) {
            "password_reset_token_invalid" -> PasswordResetRefusal.TOKEN_INVALID
            "password_reset_token_expired" -> PasswordResetRefusal.TOKEN_EXPIRED
            "password_reset_token_consumed" -> PasswordResetRefusal.TOKEN_CONSUMED
            "validation_failed" -> PasswordResetRefusal.WEAK_PASSWORD.takeIf { error.details?.field == "newPassword" }
            else -> null
        }
    }

    private fun readResetError(text: String): PasswordResetErrorDto? = try {
        ApiJson.decodeFromString(PasswordResetErrorDto.serializer(), text)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    private companion object {
        const val LOGIN_PATH = "/api/auth/login"
        const val LOGOUT_PATH = "/api/auth/logout"
        const val RESET_PATH = "/api/auth/password-reset/request"
        const val CONSUME_PATH = "/api/auth/password-reset/consume"
        const val START_PATH = "/api/auth/external/start"
        const val HANDOFF_PATH = "/api/auth/external/handoff"
        const val APPLE_NATIVE_PATH = "/api/auth/external/apple/native"
        const val SIGN_IN_PURPOSE = "signIn"
        const val NATIVE_FLOW = "native"

        /** Where the server sends the browser of an app's sign-in back to: `alldots://sign-in`. */
        const val APP_CALLBACK_SCHEME = "alldots"
        const val APP_SIGN_IN_HOST = "sign-in"
        const val EXTERNAL_CODE_PREFIX = "external_"
    }
}

/** The signed-in session of [person], in the step that read or stored it. */
private fun StoredSession.ofPerson(person: SessionUser): Session =
    Session(serverUrl, person, StoredSessionStep.numberOf(this))

/** The refusal a callback's `error` or a native answer's code names; an unknown code is a plain failure. */
private fun refusalOf(code: String): ExternalSignInRefusal = when (code) {
    "external_sign_in_cancelled" -> ExternalSignInRefusal.CANCELLED
    "external_sign_in_refused" -> ExternalSignInRefusal.NOT_LINKED
    else -> ExternalSignInRefusal.FAILED
}

/**
 * A provider the server has not set up answers its start with `400 external_provider_unavailable`; that is the
 * server's state, not a malformed request, so it reads as [FailureKind.UNAVAILABLE].
 */
private fun ApiResponse.unavailableProvider(): ApiResponse {
    val refused = this as? ApiResponse.Failure ?: return this
    val code = refused.body?.takeIf { refused.status == HTTP_BAD_REQUEST }?.let(::refusalCode)
    return if (code == "external_provider_unavailable") refused.copy(kind = FailureKind.UNAVAILABLE) else this
}

private fun refusalCode(text: String): String? = try {
    ApiJson.decodeFromString(RefusalCodeDto.serializer(), text).code
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

private const val HTTP_BAD_REQUEST = 400
