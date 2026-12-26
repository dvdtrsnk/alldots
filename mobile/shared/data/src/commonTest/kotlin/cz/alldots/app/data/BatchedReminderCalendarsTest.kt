package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceReminderCalendar
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** The months a plan of the reminders reads. */
private val MONTHS = listOf(
    CalendarDay(2026, 12, 1) to CalendarDay(2026, 12, 31),
    CalendarDay(2027, 1, 1) to CalendarDay(2027, 1, 31),
)

@OptIn(ExperimentalCoroutinesApi::class)
class BatchedReminderCalendarsTest {
    @Test fun `fifty shared projects take at most two batches for each month`() = runTest {
        val server = FiftyProjectsServer(StandardTestDispatcher(testScheduler))
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val api = AuthenticatedApi(ApiClient(server.engine), storage) {}
        val calendars = BatchedReminderCalendars(api, HttpSpacesRepository(api))
        val active = assertIs<RepositoryResult.Content<List<SpaceReminderCalendar>>>(calendars.active()).value
        assertEquals(SHARED_PROJECTS, active.size)
        val tenants = listOf(HttpCalendarRepository(api, CalendarChanges())) + active.map { it.calendar }
        suspend fun read(): List<RepositoryResult<CalendarWindow>> = calendars.together {
            coroutineScope {
                tenants.flatMap { tenant -> MONTHS.map { (from, to) -> async { tenant.window(from, to) } } }
                    .awaitAll()
            }
        }
        read()
        val before = server.batches

        val windows = read()

        assertTrue(windows.all { it is RepositoryResult.Content }, "$windows")
        val batches = server.batches - before
        assertTrue(batches in 1..2 * MONTHS.size, "$batches batches")
    }
}
