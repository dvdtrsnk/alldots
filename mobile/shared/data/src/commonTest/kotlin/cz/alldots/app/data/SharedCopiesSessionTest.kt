package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

@OptIn(ExperimentalAtomicApi::class)
class SharedCopiesSessionTest {
    @Test fun `a late copies read stays with the session that asked`() = runTest {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "first")) }
        val waiting = CompletableDeferred<Unit>()
        val engine = MockEngine {
            waiting.await()
            respond(
                """{"copies":[{"spaceId":"s1","originalId":"a","copyId":"b"}]}""",
                headers = headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        val api = AuthenticatedApi(ApiClient(engine), storage) {}
        val states = TenantStates { api }
        val copies = SharedCopies(api, states)
        val pending = async { copies.current() }
        runCurrent()
        storage.save(StoredSession("https://s.example", "second"))
        waiting.complete(Unit)
        assertEquals("b", pending.await()?.of("a")?.get("s1"))
        assertNull(states.of(Tenant.Personal).copies.load().list)
    }
}
