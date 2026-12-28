package cz.alldots.app.data

import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceReminderCalendar
import cz.alldots.app.domain.SpaceReminderCalendars
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map

/**
 * The calendar of each space the person is an active member of, read over the space's own api of [api], with the reads
 * of all tenants sent many in one request.
 */
class BatchedReminderCalendars(
    private val api: AuthenticatedApi,
    private val spaces: SpacesRepository,
) : SpaceReminderCalendars {
    override suspend fun active(): RepositoryResult<List<SpaceReminderCalendar>> = spaces.spaces().map { found ->
        found.map { SpaceReminderCalendar(it, HttpCalendarRepository(api.inSpace(it.id), CalendarChanges())) }
    }

    override suspend fun <T> together(reads: suspend () -> T): T = api.batched { reads() }
}
