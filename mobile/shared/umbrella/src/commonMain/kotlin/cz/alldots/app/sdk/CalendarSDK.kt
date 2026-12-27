package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpCalendarAgendaRepository
import cz.alldots.app.data.HttpCalendarCatalogRepository
import cz.alldots.app.data.HttpCalendarRepository
import cz.alldots.app.data.HttpInvitationRepository
import cz.alldots.app.data.HttpMailboxRepository
import cz.alldots.app.data.HttpSleepRepository
import cz.alldots.app.data.MergedCalendarAgendaRepository
import cz.alldots.app.data.MergedCalendarCatalogRepository
import cz.alldots.app.data.MergedCalendarRepository
import cz.alldots.app.data.SharedContent
import cz.alldots.app.data.SpaceCalendars
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.SearchCalendar
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.presentation.CalendarAgendaViewModel
import cz.alldots.app.presentation.CalendarAgendaViewModelFactory
import cz.alldots.app.presentation.CalendarListViewModel
import cz.alldots.app.presentation.CalendarViewModel
import cz.alldots.app.presentation.CalendarViewModelFactory
import cz.alldots.app.presentation.InvitationsViewModel
import cz.alldots.app.presentation.NewCalendarItemViewModel
import cz.alldots.app.presentation.UndoCenter
import cz.alldots.app.presentation.deviceMinutes
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.merge

/**
 * The calendar part of [HomeSDK]. Its ViewModels share one change counter, so a calendar hidden, an invitation
 * answered or an item created in one of them is read by the others, and they follow the changes the server reports
 * through [sync]. The calendar and its list also ask the server to sync the internet accounts' calendars. Every call
 * creates a new ViewModel that the caller owns. [changes] are shared with the Podrobnosti sheet of the same window,
 * whose changes the calendar shows at once.
 *
 * The calendar, its agenda and its list show the personal tenant together with every space the person is an active
 * member of ([spaces]), merged on the device: each tenant read by its own repository, each space's through [spaceOf],
 * with its times converted between the [zones] of the space and the person. The projects of [shared] colour what a
 * shared project holds and are what a new item can be put in. The agenda's [search] asks the same tenants. A space in
 * [lostSpaces] leaves them.
 */
@Suppress("LongParameterList") // The composition root hands over each part the calendar shares with the window.
class CalendarSDK internal constructor(
    api: AuthenticatedApi,
    sync: SyncChanges,
    changes: CalendarChanges,
    items: ItemRepository,
    undo: UndoCenter,
    spaces: SpacesRepository,
    zones: SpaceZones,
    search: SearchEverywhere,
    spaceOf: (String) -> SpaceCalendars,
    lostSpaces: Flow<String>,
    shared: SharedContent,
    me: () -> String?,
) {
    private val viewModels = CalendarViewModelFactory(
        MergedCalendarRepository(
            HttpCalendarRepository(api, changes, decoding = Dispatchers.Default),
            spaces,
            zones,
            spaceOf,
            shared.catalog::projectTree,
            api,
            shared.tenants,
            shared::copyIds,
        ),
        MergedCalendarCatalogRepository(
            HttpCalendarCatalogRepository(api, changes),
            spaces,
            spaceOf,
            shared.catalog::projectTree,
            api,
        ),
        HttpInvitationRepository(api, changes),
        changes,
        HttpMailboxRepository(api),
        api.changes.events,
        sync,
        HttpSleepRepository(api),
        deviceMinutes(),
        items,
        undo,
        lostSpaces,
        shared.catalog::projects,
        me,
    )
    private val agenda = CalendarAgendaViewModelFactory(
        MergedCalendarAgendaRepository(
            HttpCalendarAgendaRepository(api),
            spaces,
            zones,
            spaceOf,
            shared.catalog::projectTree,
            api,
            shared.tenants,
            shared::copyIds,
        ),
        SearchCalendar(search, zones),
        merge(api.changes.events, sync.changesOfSpaces(SyncTopic.CALENDAR), sync.changesOfSpaces(SyncTopic.ITEMS)),
        lostSpaces,
    )

    /** [initialDay] is the device's current day, `YYYY-MM-DD`; the first answer of the server names today. */
    fun calendarViewModel(initialDay: String): CalendarViewModel = viewModels.calendarViewModel(initialDay)

    fun calendarListViewModel(): CalendarListViewModel = viewModels.calendarListViewModel()

    fun invitationsViewModel(): InvitationsViewModel = viewModels.invitationsViewModel()

    /** [day] is the day the sheet was opened for, `YYYY-MM-DD`. */
    fun itemFormViewModel(day: String): NewCalendarItemViewModel = viewModels.newCalendarItemViewModel(day)

    /** The calendar as a list from [from] on, `YYYY-MM-DD`. */
    fun calendarAgendaViewModel(from: String): CalendarAgendaViewModel = agenda.calendarAgendaViewModel(from)
}
