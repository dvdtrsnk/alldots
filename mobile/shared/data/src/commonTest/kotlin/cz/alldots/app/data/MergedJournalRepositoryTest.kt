package cz.alldots.app.data

import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodPage
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val DAY = "2026-12-20"
private const val TIMELINE = "/api/calendar/timeline"

private fun event(id: String, from: String? = null, date: String = DAY, endDate: String? = null): String {
    val times = from?.let { ""","timeFrom":"$it"""" } ?: ""","allDay":true"""
    val end = endDate?.let { ""","endDate":"$it"""" }.orEmpty()
    return """{"kind":"event","id":"$id","title":"$id","date":"$date"$end$times}"""
}

class MergedJournalRepositoryTest {
    private var own = emptyList<String>()
    private val timelines = mutableMapOf<String, List<String>>()
    private val statuses = mutableMapOf<String, HttpStatusCode>()

    private val server = PersonScreensServer { space, path, _ ->
        when {
            space != null -> statuses[space]?.let { failed(it) }
                ?: json(timeline(space))
            path.startsWith("/api/journal/") -> json(page(path.substringAfterLast('/')))
            else -> failed(HttpStatusCode.NotFound)
        }
    }

    private fun timeline(space: String) =
        """{"timezone":"UTC","today":"$DAY","now":{"date":"$DAY","time":"10:00"},"from":"$DAY","to":"$DAY",""" +
            """"items":[${timelines[space].orEmpty().joinToString(",")}]}"""

    private fun page(key: String) =
        """{"period":"$key","range":{"from":"$DAY","to":"$DAY"},"today":"$DAY","events":[${own.joinToString(",")}]}"""

    private val zones = SpaceZones({ RepositoryResult.Content(emptyList()) }) {
        RepositoryResult.Content(CollectionSchema(DAY, emptyList(), "Europe/Prague"))
    }
    private val repository =
        MergedJournalRepository(HttpJournalRepository(server.recorder.api), server.shared, zones)

    private suspend fun day(type: JournalPeriodType = JournalPeriodType.DAY, key: String = DAY): JournalPeriodPage =
        assertIs<RepositoryResult.Content<JournalPeriodPage>>(repository.period(JournalPeriod(type, key))).value

    @Test fun `the events of shared projects stand between the personal ones by their time`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        own = listOf(event("p-noon", "12:00"), event("same", "15:00"))
        timelines[SPACE_A] = listOf(event("a-morning", "09:00"), event("a-all"), event("same", "15:00"))
        timelines[SPACE_B] = listOf(
            event("b-evening", "20:00"),
            event("b-night", "23:00", date = "2026-12-19", endDate = DAY),
            event("b-other", "10:00", date = "2026-12-21"),
        )

        val events = day().events

        assertEquals(listOf("a-all", "a-morning", "p-noon", "same", "b-evening", "b-night"), events.map { it.id })
        assertEquals(Tenant.Space(SPACE_A), events.first { it.id == "same" }.tenant)
        assertEquals(Tenant.Space(SPACE_B), server.shared.tenants.of("b-evening"))
    }

    @Test fun `a space on another clock gives the events that fall on the day here`() = runTest {
        server.projects = mapOf(SPACE_A to "Tokio")
        server.zones = mapOf(SPACE_A to "Asia/Tokyo")
        timelines[SPACE_A] = listOf(
            event("only-there", "03:00"),
            event("only-here", "05:00", date = "2026-12-21"),
        )

        val events = day().events

        assertEquals(listOf("only-here"), events.map { it.id })
        assertEquals(21 * 60, events.single().timeFrom?.minutes)
    }

    @Test fun `a shared project that fails is named and one without a calendar is not`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        own = listOf(event("p", "12:00"))
        statuses[SPACE_A] = HttpStatusCode.InternalServerError
        statuses[SPACE_B] = HttpStatusCode.NotFound

        val read = day()

        assertEquals(listOf("p"), read.events.map { it.id })
        assertEquals(listOf("Chata"), read.unavailableProjects)
    }

    @Test fun `no period longer than a day reads the shared projects`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")

        day(JournalPeriodType.WEEK, "2026-W51")
        day(JournalPeriodType.MONTH, "2026-12")
        day(JournalPeriodType.QUARTER, "2026-Q4")
        day(JournalPeriodType.YEAR, "2026")

        assertEquals(emptyList(), server.paths().filterNot { it.startsWith("/api/journal/") })
        day()
        assertEquals(listOf("/api/spaces/$SPACE_A$TIMELINE"), server.paths().filter { it.endsWith(TIMELINE) })
    }
}
