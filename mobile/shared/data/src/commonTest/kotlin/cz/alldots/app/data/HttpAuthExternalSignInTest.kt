package cz.alldots.app.data

import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AppleSignInCredential
import cz.alldots.app.domain.AppleSignInStart
import cz.alldots.app.domain.ExternalSignInOutcome
import cz.alldots.app.domain.ExternalSignInProvider
import cz.alldots.app.domain.ExternalSignInRefusal
import cz.alldots.app.domain.ExternalSignInStart
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SessionStatus
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val DEVICE =
    DeviceInfo(AppPlatform.IOS, "11111111-1111-4111-8111-111111111111", "Test iPhone", "iphone", "26.0", "1.0")
private const val USER_JSON = """{"id":"u1","email":"a@b.cz","locale":"cs","role":"member"}"""
private const val SERVER = "https://s.example"

class HttpAuthExternalSignInTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<JsonObject>()
    private val storage = InMemorySessionStorage()

    private fun repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpAuthRepository {
        val engine = MockEngine { request ->
            requests += request
            val text = request.body.toByteArray().decodeToString()
            if (text.isNotEmpty()) bodies += Json.parseToJsonElement(text).jsonObject
            handler(request)
        }
        return HttpAuthRepository(ApiClient(engine), storage, DEVICE)
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun JsonObject.text(name: String): String? = (this[name] as? JsonPrimitive)?.content

    private val browserStart = ExternalSignInStart(SERVER, "https://provider.example/authorize", "the-verifier")
    private val appleStart = AppleSignInStart(SERVER, "the-state", "the-nonce", "the-verifier")
    private val credential = AppleSignInCredential("id-token", "auth-code", "Jan", null)

    @Test
    fun theChallengeIsTheUnpaddedBase64UrlOfTheSha256OfTheVerifier() {
        // SHA-256 of "abc" is ba7816bf…f20015ad, the FIPS 180-2 example; its base64url has a "-" and a "_".
        assertEquals("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0", handoffChallenge("abc"))
    }

    @Test
    fun eachVerifierIsNewAnd43Base64UrlCharacters() {
        val verifiers = List(8) { newHandoffVerifier() }
        assertEquals(verifiers.size, verifiers.toSet().size)
        verifiers.forEach { assertTrue(Regex("^[A-Za-z0-9_-]{43}$").matches(it), it) }
    }

    @Test
    fun aBrowserStartSendsTheChallengeOfTheVerifierItKeeps() = runTest {
        val result = repository { json("""{"authorizeUrl":"https://accounts.example/auth"}""") }
            .startExternalSignIn(SERVER, ExternalSignInProvider.MICROSOFT)

        val start = assertIs<RepositoryResult.Content<ExternalSignInStart>>(result).value
        assertEquals("https://accounts.example/auth", start.authorizeUrl)
        assertEquals(SERVER, start.serverUrl)
        assertEquals("$SERVER/api/auth/external/start", requests.single().url.toString())
        val body = bodies.single()
        assertEquals("signIn", body.text("purpose"))
        assertEquals("ios", body.text("platform"))
        assertEquals("microsoft", body.text("provider"))
        assertEquals(handoffChallenge(start.verifier), body.text("handoffChallenge"))
        assertNull(body["flow"])
    }

    @Test
    fun aStartTheServerCannotServeIsUnavailable() = runTest {
        val result = repository { json("""{"error":"internal"}""", HttpStatusCode.InternalServerError) }
            .startExternalSignIn(SERVER, ExternalSignInProvider.GOOGLE)
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun aProviderTheServerHasNotSetUpIsUnavailableForBothStarts() = runTest {
        val repository = repository {
            json(
                """{"error":"This sign-in provider is not available","code":"external_provider_unavailable"}""",
                HttpStatusCode.BadRequest,
            )
        }
        val browser = repository.startExternalSignIn(SERVER, ExternalSignInProvider.GOOGLE)
        val apple = repository.startAppleSignIn(SERVER)
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(browser).kind)
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(apple).kind)
    }

    @Test
    fun anotherRefusedStartStaysRejected() = runTest {
        val result = repository { json("""{"error":"bad","code":"validation_failed"}""", HttpStatusCode.BadRequest) }
            .startExternalSignIn(SERVER, ExternalSignInProvider.GOOGLE)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun aReturnedHandoffIsExchangedWithTheVerifierAndSignsIn() = runTest {
        val repository = repository { json("""{"token":"tok","user":$USER_JSON}""") }

        val result = repository.finishExternalSignIn(browserStart, "alldots://sign-in?handoff=one-time")

        val outcome = assertIs<ExternalSignInOutcome.SignedIn>(assertIs<RepositoryResult.Content<*>>(result).value)
        assertEquals("a@b.cz", outcome.session.user.email)
        assertEquals("$SERVER/api/auth/external/handoff", requests.single().url.toString())
        val body = bodies.single()
        assertEquals("one-time", body.text("handoff"))
        assertEquals("the-verifier", body.text("handoffVerifier"))
        assertEquals("ios", body.text("platform"))
        assertEquals(DEVICE.deviceId, body.text("deviceId"))
        assertEquals("iphone", body.text("deviceKind"))
        assertEquals(StoredSession(SERVER, "tok"), storage.load())
        assertIs<SessionStatus.SignedIn>(repository.status.value)
    }

    @Test
    fun aHandoffTheServerRefusesIsAFailedSignInThatKeepsNothing() = runTest {
        val result = repository { json("""{"error":"unauthorized"}""", HttpStatusCode.Unauthorized) }
            .finishExternalSignIn(browserStart, "alldots://sign-in?handoff=used")

        val outcome = assertIs<RepositoryResult.Content<ExternalSignInOutcome>>(result).value
        assertEquals(ExternalSignInOutcome.Refused(ExternalSignInRefusal.FAILED), outcome)
        assertNull(storage.load())
    }

    @Test
    fun aHandoffThatCannotBeSentStaysUnavailable() = runTest {
        val result = repository { throw IllegalStateException("offline") }
            .finishExternalSignIn(browserStart, "alldots://sign-in?handoff=code")
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test
    fun anErrorOfTheCallbackIsTheRefusalItNamesWithoutARequest() = runTest {
        val repository = repository { error("no request expected") }
        val expected = mapOf(
            "external_sign_in_cancelled" to ExternalSignInRefusal.CANCELLED,
            "external_sign_in_refused" to ExternalSignInRefusal.NOT_LINKED,
            "external_sign_in_failed" to ExternalSignInRefusal.FAILED,
            "external_identity_in_use" to ExternalSignInRefusal.FAILED,
        )
        for ((code, refusal) in expected) {
            val result = repository.finishExternalSignIn(browserStart, "alldots://sign-in?error=$code")
            assertEquals(RepositoryResult.Content(ExternalSignInOutcome.Refused(refusal)), result, code)
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun anotherAddressIsInvalidAndSendsNothing() = runTest {
        val repository = repository { error("no request expected") }
        for (url in listOf(
            "alldots://oauth?handoff=code",
            "https://sign-in?handoff=code",
            "alldots://sign-in",
            "alldots://sign-in?result=linked",
            "not a url",
        )) {
            val result = repository.finishExternalSignIn(browserStart, url)
            assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(result).kind, url)
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun anAppleStartAsksForTheNativeFlowAndKeepsStateNonceAndVerifier() = runTest {
        val result = repository { json("""{"state":"st","nonce":"no"}""") }.startAppleSignIn(SERVER)

        val start = assertIs<RepositoryResult.Content<AppleSignInStart>>(result).value
        assertEquals("st", start.state)
        assertEquals("no", start.nonce)
        val body = bodies.single()
        assertEquals("apple", body.text("provider"))
        assertEquals("native", body.text("flow"))
        assertEquals("signIn", body.text("purpose"))
        assertEquals(handoffChallenge(start.verifier), body.text("handoffChallenge"))
    }

    @Test
    fun anAppleAnswerIsSentWithTheStateVerifierAndNameAndSignsIn() = runTest {
        val repository = repository { json("""{"token":"tok","user":$USER_JSON}""") }

        val result = repository.finishAppleSignIn(appleStart, credential)

        assertIs<ExternalSignInOutcome.SignedIn>(assertIs<RepositoryResult.Content<*>>(result).value)
        assertEquals("$SERVER/api/auth/external/apple/native", requests.single().url.toString())
        val body = bodies.single()
        assertEquals("the-state", body.text("state"))
        assertEquals("id-token", body.text("identityToken"))
        assertEquals("auth-code", body.text("authorizationCode"))
        assertEquals("the-verifier", body.text("handoffVerifier"))
        assertEquals("Jan", body["fullName"]?.jsonObject?.get("givenName")?.jsonPrimitive?.content)
        assertNull(body["fullName"]?.jsonObject?.get("familyName"))
        assertEquals(StoredSession(SERVER, "tok"), storage.load())
    }

    @Test
    fun anAppleAnswerWithoutANameSendsNone() = runTest {
        repository { json("""{"token":"tok","user":$USER_JSON}""") }
            .finishAppleSignIn(appleStart, credential.copy(givenName = null))
        assertNull(bodies.single()["fullName"])
    }

    @Test
    fun anAppleRefusalIsTheRefusalItNames() = runTest {
        val refusals = listOf(
            "external_sign_in_refused" to ExternalSignInRefusal.NOT_LINKED,
            "external_sign_in_cancelled" to ExternalSignInRefusal.CANCELLED,
            "external_sign_in_failed" to ExternalSignInRefusal.FAILED,
        )
        for ((code, refusal) in refusals) {
            val result = repository { json("""{"error":{"code":"$code"}}""", HttpStatusCode.BadRequest) }
                .finishAppleSignIn(appleStart, credential)
            assertEquals(RepositoryResult.Content(ExternalSignInOutcome.Refused(refusal)), result, code)
        }
        assertNull(storage.load())
    }

    @Test
    fun anAppleAnswerTheServerFindsMalformedStaysRejected() = runTest {
        val result = repository {
            json("""{"error":"bad","code":"validation_failed"}""", HttpStatusCode.BadRequest)
        }.finishAppleSignIn(appleStart, credential)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }
}
