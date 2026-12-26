package cz.alldots.app.data

import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private fun row(id: String, date: String?, status: String = "ready") =
    """{"id":"$id","displayName":"$id","date":${date?.let { "\"$it\"" }},"status":"$status"}"""

private const val TRANSCRIPTS = "/api/transcripts"

class MergedRecordingsRepositoryTest {
    private val rows = mutableMapOf<String?, List<String>>()
    private val statuses = mutableMapOf<String?, HttpStatusCode>()
    private var held: suspend (String?) -> Unit = {}

    private val server = PersonScreensServer { space, _, _ ->
        held(space)
        statuses[space]?.let { failed(it) }
            ?: json("""{"transcripts":[${rows[space].orEmpty().joinToString(",")}]}""")
    }
    private val repository = MergedRecordingsRepository(HttpRecordingsRepository(server.recorder.api), server.shared)

    private suspend fun list(): List<RecordingEntry> =
        assertIs<RepositoryResult.Content<List<RecordingEntry>>>(repository.list(null)).value

    private fun asked(): List<String> = server.paths().filter { it.endsWith(TRANSCRIPTS) }

    @Test fun `without a shared project the list is the request of today`() = runTest {
        rows[null] = listOf(row("a", "2026-12-01"))

        assertEquals(listOf("a"), list().map { it.id })
        assertEquals(listOf(TRANSCRIPTS), asked())
    }

    @Test fun `the tenants are one list newest first and a doubled id is the shared one`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        rows[null] = listOf(row("p1", "2026-12-05"), row("same", "2026-12-04"), row("undated", null))
        rows[SPACE_A] = listOf(row("a1", "2026-12-06"), row("same", "2026-12-03"))
        rows[SPACE_B] = listOf(row("b1", "2026-12-02"))

        val found = list()

        assertEquals(listOf("a1", "p1", "same", "b1", "undated"), found.map { it.id })
        assertEquals(Tenant.Space(SPACE_A), found.first { it.id == "same" }.tenant)
        assertEquals(Tenant.Space(SPACE_A), server.shared.tenants.of("same"))
        assertEquals(Tenant.Personal, server.shared.tenants.of("p1"))
    }

    @Test fun `the list holds at most one hundred of all tenants`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        rows[null] = (1..80).map { row("p$it", "2026-11-01") }
        rows[SPACE_A] = (1..80).map { row("a$it", "2026-12-01") }

        val found = list()

        assertEquals(100, found.size)
        assertEquals(80, found.count { it.tenant != Tenant.Personal })
    }

    @Test fun `what one screen could not read stays told whatever another screen reads`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        statuses[SPACE_A] = HttpStatusCode.InternalServerError
        list()
        val other = repository.forScreen()
        statuses.clear()

        other.list(null)

        assertEquals(listOf("Chata"), repository.unavailableProjects)
        assertEquals(emptyList(), other.unavailableProjects)
    }

    @Test fun `fifty shared projects are asked at once`() = runTest {
        server.projects = (1..50).associate { "space-$it" to "P$it" }
        val all = CompletableDeferred<Unit>()
        var waiting = 0
        held = { space ->
            if (space != null) {
                if (++waiting == 50) all.complete(Unit)
                all.await()
            }
        }

        list()

        assertEquals(51, asked().size)
    }

    @Test fun `a shared project that fails is named until it answers and one without the route is not`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        rows[null] = listOf(row("p1", "2026-12-05"))
        statuses[SPACE_A] = HttpStatusCode.InternalServerError
        statuses[SPACE_B] = HttpStatusCode.NotFound

        assertEquals(listOf("p1"), list().map { it.id })
        assertEquals(listOf("Chata"), repository.unavailableProjects)

        statuses.clear()
        list()

        assertEquals(emptyList(), repository.unavailableProjects)
    }

    @Test fun `a failed personal read fails the list`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        statuses[null] = HttpStatusCode.InternalServerError

        assertIs<RepositoryResult.Failure>(repository.list(null))
    }

    @Test fun `the poll asks only the tenants with a recording in process`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        rows[null] = listOf(row("p1", "2026-12-05"))
        rows[SPACE_A] = listOf(row("a1", "2026-12-06", status = "processing"))
        rows[SPACE_B] = listOf(row("b1", "2026-12-02"))
        val shown = list()
        val before = asked().size
        rows[SPACE_A] = listOf(row("a1", "2026-12-06"))

        val next = assertIs<RepositoryResult.Content<List<RecordingEntry>>>(repository.refreshProcessing(shown)).value

        assertEquals(listOf("/api/spaces/$SPACE_A$TRANSCRIPTS"), asked().drop(before))
        assertEquals(listOf("a1", "p1", "b1"), next.map { it.id })
    }
}
