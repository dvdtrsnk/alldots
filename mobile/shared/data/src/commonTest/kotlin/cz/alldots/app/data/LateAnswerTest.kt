package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val PATH = "/api/tasks/$MOVED_TASK/audio"

@OptIn(ExperimentalCoroutinesApi::class)
class LateAnswerTest {
    private enum class Path { SEND, UPLOAD }

    @Test fun `an answer that arrives after its session ended records no move and no refusal`() = runTest {
        for (path in Path.entries) {
            for (signsOut in listOf(false, true)) {
                val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "first")) }
                lateinit var api: AuthenticatedApi
                val engine = MockEngine { request ->
                    if (!request.url.encodedPath.endsWith("/audio")) {
                        return@MockEngine respond("{}", HttpStatusCode.ServiceUnavailable)
                    }
                    if (signsOut) storage.save(StoredSession("https://s.example", "second"))
                    // The space as a screen of whoever is signed in when the answer arrives holds it.
                    api.spaceAccess(FIRST_SPACE)
                    val headers = headersOf(
                        MOVED_HEADER to listOf(FIRST_SPACE),
                        HttpHeaders.ContentType to listOf("application/json"),
                    )
                    respond("""{"error":{"code":"$SPACE_READ_ONLY_CODE"}}""", HttpStatusCode.Forbidden, headers)
                }
                api = AuthenticatedApi(ApiClient(engine), storage) {}
                val moves = mutableListOf<MovedItem>()
                val collecting = launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
                    api.movedItems.collect { moves += it }
                }

                when (path) {
                    Path.SEND -> api.send(HttpMethod.Post, PATH, body = "{}")
                    Path.UPLOAD -> api.upload(PATH, RawBody("audio/mp4", byteArrayOf(1)), emptyList())
                }
                runCurrent()
                collecting.cancel()

                val told = listOf(MovedItem(MOVED_TASK, Tenant.Personal, Tenant.Space(FIRST_SPACE)))
                assertEquals(if (signsOut) emptyList() else told, moves, "$path $signsOut")
                assertEquals(!signsOut, api.spaceAccess(FIRST_SPACE).readOnly.value, "$path $signsOut")
            }
        }
    }
}
