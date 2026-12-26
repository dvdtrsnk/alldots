package cz.alldots.app.data

import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private fun habitJson(seriesId: String, name: String) =
    """{"seriesId":"$seriesId","name":"$name","status":"active","enabledOn":"2026-12-01",
    "stats":{"currentStreak":0,"bestStreak":0,"doneCount":0,"weekdayRates":[]},"days":[]}"""

@OptIn(ExperimentalAtomicApi::class)
class MergedHabitsRepositoryTest {
    private var spaces = listOf(spaceJson(SPACE_A, "Alfa"), spaceJson(SPACE_B, "Beta"))
    private var failing = setOf<String?>()
    private val habits = mutableMapOf<String?, List<String>>()

    /** When set, a read of the habits is answered only once this many of them are out together. */
    private var together: Int? = null
    private val out = AtomicInt(0)
    private val allOut = CompletableDeferred<Unit>()

    private val recorder: Recorder = sharedProjectsRecorder({ spaces }) { space, path, request ->
        together?.let { expected ->
            if (path == "/api/habits") {
                if (out.addAndFetch(1) == expected) allOut.complete(Unit)
                allOut.await()
            }
        }
        when {
            space in failing -> failure()
            request.method != HttpMethod.Get -> json("{}")
            path == "/api/habits" -> {
                val today = if (space == null) "2026-12-25" else "2026-12-26"
                json("""{"today":"$today","habits":[${habits[space].orEmpty().joinToString(",")}]}""")
            }
            else -> failure()
        }
    }

    private val shared by lazy { recorder.sharedContent() }

    private fun repository(): HabitsRepository =
        MergedHabitsRepository(HttpHabitsRepository(recorder.api), shared) {
            HttpHabitsRepository(recorder.api.inSpace(it))
        }

    private suspend fun load(repository: HabitsRepository): Habits =
        assertIs<RepositoryResult.Content<Habits>>(repository.load(30)).value

    @Test fun `the habits of every tenant are one list with the personal today`() = runTest {
        habits[null] = listOf(habitJson("own", "Own"), habitJson("moved", "stale"))
        habits[SPACE_A] = listOf(habitJson("a", "A"), habitJson("moved", "current"))

        val loaded = load(repository())

        assertEquals("2026-12-25", loaded.today)
        assertEquals(
            listOf(
                Triple("own", "Own", Tenant.Personal),
                Triple("a", "A", Tenant.Space(SPACE_A)),
                Triple("moved", "current", Tenant.Space(SPACE_A)),
            ),
            loaded.habits.map { Triple(it.seriesId, it.name, it.tenant) },
        )
    }

    @Test fun `a failed shared tenant is left out and a failed personal one fails`() = runTest {
        habits[null] = listOf(habitJson("own", "Own"))
        habits[SPACE_B] = listOf(habitJson("b", "B"))
        failing = setOf(SPACE_A)

        assertEquals(listOf("own", "b"), load(repository()).habits.map { it.seriesId })

        failing = setOf(null)
        assertIs<RepositoryResult.Failure>(repository().load(30))
    }

    @Test fun `a series is completed and tracked in the tenant it was seen in`() = runTest {
        habits[null] = listOf(habitJson("own", "Own"))
        habits[SPACE_B] = listOf(habitJson("b", "B"))
        val repository = repository()
        load(repository)
        recorder.requests.clear()

        repository.complete("b", "2026-12-25")
        repository.setTracked("b", false)
        repository.complete("own", "2026-12-25")
        repository.complete("never seen", "2026-12-25")

        assertEquals(
            listOf(true, true, false, false),
            recorder.requests.map { it.url.encodedPath.startsWith("/api/spaces/$SPACE_B/api/") },
        )
    }

    @Test fun `a series of a project that did not answer is still completed there`() = runTest {
        habits[SPACE_B] = listOf(habitJson("b", "B"))
        val repository = repository()
        load(repository)
        failing = setOf(SPACE_B)
        load(repository)
        failing = emptySet()
        recorder.requests.clear()

        repository.complete("b", "2026-12-25")

        assertTrue(recorder.requests.single().url.encodedPath.startsWith("/api/spaces/$SPACE_B/api/"))
    }

    @Test fun `the open task of a shared habit is known to be in its space`() = runTest {
        habits[SPACE_B] = listOf(habitJson("b", "B").replace("\"days\":[]", "\"currentItemId\":\"task-b\",\"days\":[]"))

        load(repository())

        assertEquals(Tenant.Space(SPACE_B), shared.tenants.of("task-b"))
    }

    @Test fun `fifty shared projects are read in one call`() = runTest {
        spaces = (1..50).map { spaceJson(sharedSpaceId(it), "p$it") }
        spaces.indices.forEach { habits[sharedSpaceId(it + 1)] = listOf(habitJson("s$it", "S$it")) }

        together = 51

        val loaded = load(repository())

        assertEquals(50, loaded.habits.size)
    }

    @Test fun `an unread list of shared projects fails the load and forgets no series`() = runTest {
        habits[SPACE_B] = listOf(habitJson("b", "B"))
        val repository = repository()
        load(repository)

        val listed = spaces
        spaces = listOf("unreadable")
        assertIs<RepositoryResult.Failure>(repository.load(30))
        spaces = listed
        repository.complete("b", "2026-12-25")

        assertTrue(recorder.requests.last().url.encodedPath.startsWith("/api/spaces/$SPACE_B/"))
    }
}
