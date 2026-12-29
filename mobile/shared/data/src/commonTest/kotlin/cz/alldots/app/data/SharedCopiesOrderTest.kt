package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals

/** Which answer on copies is kept, for reads and changes made while other reads are asked. */
@OptIn(ExperimentalAtomicApi::class)
class SharedCopiesOrderTest {
    private enum class Step { ASK_ANEW, ASK_SERVER, CHANGE, ANSWER_FIRST, ANSWER_SECOND }

    /** [kept] is the number of the request whose answer is kept at the end, `null` for no list. */
    private data class Case(val name: String, val steps: List<Step>, val kept: Int?)

    private val cases = listOf(
        Case("a first read, then a change", listOf(Step.ASK_ANEW, Step.CHANGE, Step.ANSWER_FIRST), null),
        Case("a server read, then a change", listOf(Step.ASK_SERVER, Step.CHANGE, Step.ANSWER_FIRST), null),
        Case(
            "a change of a kept list",
            listOf(Step.ASK_ANEW, Step.ANSWER_FIRST, Step.CHANGE),
            null,
        ),
        Case(
            "a read asked after a change",
            listOf(Step.ASK_ANEW, Step.CHANGE, Step.ASK_ANEW, Step.ANSWER_SECOND, Step.ANSWER_FIRST),
            2,
        ),
        Case(
            "the older of two reads answers first",
            listOf(Step.ASK_ANEW, Step.ASK_SERVER, Step.ANSWER_FIRST, Step.ANSWER_SECOND),
            2,
        ),
        Case(
            "the older of two reads answers last",
            listOf(Step.ASK_SERVER, Step.ASK_ANEW, Step.ANSWER_SECOND, Step.ANSWER_FIRST),
            2,
        ),
    )

    @Test fun `only an answer asked after the kept one and after the last change is kept`() = runTest {
        for (case in cases) {
            val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "token")) }
            val arrived = Channel<CompletableDeferred<Unit>>(Channel.UNLIMITED)
            var requests = 0
            val engine = MockEngine {
                val number = ++requests
                CompletableDeferred<Unit>().also { arrived.send(it) }.await()
                respond(
                    """{"copies":[{"spaceId":"s1","originalId":"a","copyId":"$number"}]}""",
                    headers = headersOf(HttpHeaders.ContentType, "application/json"),
                )
            }
            val api = AuthenticatedApi(ApiClient(engine), storage) {}
            val states = TenantStates { api }
            val copies = SharedCopies(api, states)
            val reads = mutableListOf<Job>()
            val answers = mutableListOf<CompletableDeferred<Unit>>()

            for (step in case.steps) {
                when (step) {
                    Step.ASK_ANEW -> {
                        reads += launch { copies.copies(anew = true) }
                        answers += arrived.receive()
                    }
                    Step.ASK_SERVER -> {
                        reads += launch { copies.current() }
                        answers += arrived.receive()
                    }
                    Step.CHANGE -> copies.changed()
                    // The read is waited for, so its answer is in before the next step.
                    Step.ANSWER_FIRST -> {
                        answers[0].complete(Unit)
                        reads[0].join()
                    }
                    Step.ANSWER_SECOND -> {
                        answers[1].complete(Unit)
                        reads[1].join()
                    }
                }
            }
            reads.forEach { it.join() }

            val kept = states.of(Tenant.Personal).copies.load().list?.of("a")?.get("s1")
            assertEquals(case.kept?.toString(), kept, case.name)
        }
    }
}
