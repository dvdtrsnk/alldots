package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.HabitDayState
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.RepositoryResult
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
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val HABITS = """{"today":"2026-10-16","habits":[
    {"seriesId":"s1","name":"Stretch","status":"active","enabledOn":"2026-10-13","currentItemId":"i1",
    "schedule":{"mode":"fixed","rule":{"kind":"days"}},
    "stats":{"currentStreak":2,"bestStreak":3,"doneCount":5,"rate30":0.5,"rate90":null,"rateAll":0.75,
    "weekdayRates":[1,1,1,1,1,null,null],"lastDoneOn":"2026-10-15","today":"pending"},
    "days":[{"date":"2026-10-14","state":"done"},{"date":"2026-10-15","state":"skipped"},
    {"date":"2026-10-16","state":"pending"}]},
    {"seriesId":"s2","status":"ended","enabledOn":"2026-09-01","endedOn":"2026-10-01",
    "stats":{"currentStreak":0,"bestStreak":1,"doneCount":1,"weekdayRates":[]},"days":[]}]}"""

class HttpHabitsRepositoryTest {
    private val requests = mutableListOf<String>()
    private val bodies = mutableListOf<String>()

    private fun repository(answer: (HttpRequestData) -> Pair<String, HttpStatusCode>): HttpHabitsRepository {
        val engine = MockEngine { request ->
            val query = request.url.encodedQuery.let { if (it.isEmpty()) "" else "?$it" }
            requests += "${request.method.value} ${request.url.encodedPath}$query"
            bodies += request.body.toByteArray().decodeToString()
            val (body, status) = answer(request)
            json(body, status)
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return HttpHabitsRepository(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode): HttpResponseData =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun readsTheHabitsWithTheirStatsAndDaysAndAsksForTheWindow() = runTest {
        val repository = repository { HABITS to HttpStatusCode.OK }

        val habits = assertIs<RepositoryResult.Content<Habits>>(repository.load(365)).value

        assertEquals(listOf("GET /api/habits?days=365"), requests)
        assertEquals("2026-10-16", habits.today)
        val stretch = habits.habits.first()
        assertEquals("Stretch", stretch.name)
        assertEquals(false, stretch.ended)
        assertEquals(2, stretch.stats.currentStreak)
        assertEquals(HabitDayState.PENDING, stretch.stats.today)
        assertNull(stretch.stats.rate90)
        assertEquals(
            listOf(HabitDayState.DONE, HabitDayState.SKIPPED, HabitDayState.PENDING),
            stretch.days.map { it.state },
        )
        assertEquals("2026-10-16", stretch.openDay)
        val ended = habits.habits.last()
        assertTrue(ended.ended)
        assertNull(ended.name)
        assertNull(ended.openDay)
        assertEquals(7, ended.stats.weekdayRates.size)
    }

    @Test
    fun anUnknownDayStateOrStatusIsAnUnreadableAnswer() = runTest {
        for (broken in listOf(HABITS.replace("\"skipped\"", "\"lost\""), HABITS.replace("\"active\"", "\"paused\""))) {
            val result = repository { broken to HttpStatusCode.OK }.load(365)
            assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), result)
        }
    }

    @Test
    fun aFailedReadIsTheFailureOfTheServer() = runTest {
        val result = repository { "{}" to HttpStatusCode.ServiceUnavailable }.load(365)

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), result)
    }

    @Test
    fun completesTheOccurrenceOfTheDayThroughTheSeriesRoute() = runTest {
        val repository = repository { "{}" to HttpStatusCode.Created }

        assertIs<RepositoryResult.Content<Unit>>(repository.complete("s1", "2026-10-16"))

        assertEquals(listOf("POST /api/tasks/series/s1/occurrences/2026-10-16"), requests)
        assertEquals("""{"status":"done"}""", bodies.single())
    }

    @Test
    fun tracksWithPutAndStopsWithDelete() = runTest {
        val repository = repository { "{}" to HttpStatusCode.OK }

        repository.setTracked("s1", true)
        repository.setTracked("s1", false)

        assertEquals(listOf("PUT /api/tasks/series/s1/habit", "DELETE /api/tasks/series/s1/habit"), requests)
    }

    @Test
    fun aSeriesIsTrackedWhenItsHabitIsFoundAndNotWhenTheServerHasNone() = runTest {
        assertEquals(
            RepositoryResult.Content(true),
            repository { """{"today":"2026-10-16","habit":{}}""" to HttpStatusCode.OK }.isTracked("s1"),
        )
        assertEquals(
            RepositoryResult.Content(false),
            repository { "{}" to HttpStatusCode.NotFound }.isTracked("s1"),
        )
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            repository { "{}" to HttpStatusCode.ServiceUnavailable }.isTracked("s1"),
        )
    }
}
