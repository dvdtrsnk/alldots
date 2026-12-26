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
private const val AREAS_SCHEMA = """{"tenant":{"today":"$DAY"},"databases":[{"databaseId":"db-projects",
    "key":"projects","name":"Projects","properties":[{"id":"t","key":"tags","name":"Areas","type":"multi_select",
    "options":[{"key":"home","label":"Home","color":"#34C759"}]}]}]}"""

private fun event(id: String, from: String? = null, date: String = DAY, endDate: String? = null): String {
    val times = from?.let { ""","timeFrom":"$it"""" } ?: ""","allDay":true"""
    val end = endDate?.let { ""","endDate":"$it"""" }.orEmpty()
    return """{"kind":"event","id":"$id","title":"$id","date":"$date"$end$times}"""
}

class MergedJournalRepositoryTest {
    private var own = emptyList<String>()
    private var inbox = emptyList<String>()
    private val timelines = mutableMapOf<String, List<String>>()
    private val statuses = mutableMapOf<String, HttpStatusCode>()

    private val server = PersonScreensServer { space, path, _ ->
        when {
            path.endsWith("/api/schema") -> json(AREAS_SCHEMA)
            path.endsWith("/api/databases") -> json("""{"databases":[{"id":"db-projects","key":"projects"}]}""")
            path.endsWith("/query") -> json(
                """{"items":[${space?.let { """{"id":"p-${it.take(4)}","databaseId":"db-projects",
                    "properties":{"name":"Chata"}}"""
                }.orEmpty()}],"nextCursor":null}""",
            )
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
        """{"period":"$key","range":{"from":"$DAY","to":"$DAY"},"today":"$DAY",""" +
            """"events":[${own.joinToString(",")}],"inbox":[${inbox.joinToString(",")}]}"""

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

    @Test fun `an Inbox target is in the space the server names, else where its item is known to be`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        server.shared.tenants.learn(listOf("known"), Tenant.Space(SPACE_A))
        inbox = listOf(
            """{"id":"1","openTarget":{"itemId":"named","spaceId":"$SPACE_B"}}""",
            """{"id":"2","openTarget":{"itemId":"known"}}""",
            """{"id":"3","openTarget":{"itemId":"own"}}""",
        )

        val tenants = day().inbox.map { it.target?.tenant }

        assertEquals(listOf(Tenant.Space(SPACE_B), Tenant.Space(SPACE_A), Tenant.Personal), tenants)
        assertEquals(Tenant.Space(SPACE_B), server.shared.tenants.of("named"))
    }

    @Test fun `a shared event has the colour of the area its project is filed under`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        val project = "p-${SPACE_A.take(4)}"
        server.places = """{"projectId":"$project","spaceId":"$SPACE_A","areas":["home"],"parentProjectId":null}"""
        timelines[SPACE_A] = listOf(
            """{"kind":"event","id":"e","title":"e","date":"$DAY","allDay":true,
                "project":{"id":"$project","name":"Chata"}}""",
        )

        assertEquals("#34C759", day().events.single().projectColor)
    }

    @Test fun `a space is asked for the day and its neighbours only when its clock differs`() = runTest {
        for ((zone, range) in listOf("Europe/Prague" to (DAY to DAY), "Asia/Tokyo" to ("2026-12-19" to "2026-12-21"))) {
            server.projects = mapOf(SPACE_A to "Chata")
            server.zones = mapOf(SPACE_A to zone)

            day()

            val asked = server.recorder.requests.last { it.url.encodedPath.endsWith(TIMELINE) }.url.parameters
            assertEquals(range, asked["from"] to asked["to"], zone)
        }
    }

    @Test fun `a space whose clock or events cannot be read is named and other timeline items are ignored`() = runTest {
        val task = """{"kind":"task","id":"t","title":"t","date":"$DAY","allDay":true}"""
        val cases = listOf(
            Triple("Nowhere/Nothing", listOf(event("a")), emptyList<String>() to listOf("Chata")),
            Triple("Europe/Prague", listOf("""{"kind":"event","id":"a"}"""), emptyList<String>() to listOf("Chata")),
            Triple("Europe/Prague", listOf(task, event("a")), listOf("a") to emptyList()),
        )
        for ((zone, items, expected) in cases) {
            server.projects = mapOf(SPACE_A to "Chata")
            server.zones = mapOf(SPACE_A to zone)
            timelines[SPACE_A] = items

            val read = day()

            assertEquals(expected, read.events.map { it.id } to read.unavailableProjects, "$zone $items")
        }
    }

    @Test fun `the end of an event of another clock is on the person's clock`() = runTest {
        server.projects = mapOf(SPACE_A to "Tokio")
        server.zones = mapOf(SPACE_A to "Asia/Tokyo")
        timelines[SPACE_A] = listOf(
            """{"kind":"event","id":"e","title":"e","date":"$DAY","timeFrom":"18:00","timeTo":"19:00"}""",
        )

        assertEquals(11 * 60, day().events.single().timeTo?.minutes)
    }
}
