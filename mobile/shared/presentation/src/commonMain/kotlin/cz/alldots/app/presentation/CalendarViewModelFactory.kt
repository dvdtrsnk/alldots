package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.AnswerInvitation
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CreateCalendarItem
import cz.alldots.app.domain.EditCalendarEntry
import cz.alldots.app.domain.EditCalendars
import cz.alldots.app.domain.EditSleepNight
import cz.alldots.app.domain.InternetAccountRepository
import cz.alldots.app.domain.InvitationRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.LoadCalendarWindow
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepRepository
import cz.alldots.app.domain.SyncAccountCalendars
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge
import kotlinx.datetime.Instant
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the ViewModels of the calendar, whose constructors are internal, for the SDK in the umbrella module. The
 * ViewModels share [changes], so a write made in one of them is read by the others, and follow [sync], so a change
 * the server reports (another device, a synced remote calendar) is read as well. They share one request for the sync
 * of the internet accounts' calendars too: requests made while a round is under way wait for it and go out together in
 * one more round (the server itself coalesces passes to at most one per 15 s). The calendar moves the line of the
 * present time with [clock] ([deviceMinutes] in the app). Hidden from Objective-C and Swift so that the domain types
 * it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class CalendarViewModelFactory(
    private val calendar: CalendarRepository,
    private val catalog: CalendarCatalogRepository,
    private val invitations: InvitationRepository,
    private val changes: CalendarChanges,
    private val accounts: InternetAccountRepository,
    private val dataChanges: Flow<Unit> = emptyFlow(),
    private val sync: SyncChanges = SyncChanges(),
    private val sleep: SleepRepository? = null,
    private val clock: Flow<Instant> = emptyFlow(),
    items: ItemRepository? = null,
    undo: UndoCenter? = null,
    private val lostSpaces: Flow<String> = emptyFlow(),
    private val projects: suspend () -> RepositoryResult<List<ProjectRef>> = { RepositoryResult.Content(emptyList()) },
    private val me: () -> String? = { null },
) {
    private val calendarUndo =
        if (items != null && undo != null) CalendarUndo(ItemUndo(items, undo), calendar) else null
    private val syncAccounts = SyncAccountCalendars(accounts)

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). [initialDay] is `YYYY-MM-DD`. */
    fun calendarViewModel(initialDay: String): CalendarViewModel =
        CalendarViewModel(
            initialDay,
            LoadCalendarWindow(calendar),
            changes,
            EditCalendarEntry(calendar),
            syncAccounts,
            // The calendar shows the number of invitations that wait for an answer, too, and what every space changes.
            merge(
                dataChanges,
                sync.changes(SyncTopic.CALENDAR),
                sync.changes(SyncTopic.INVITATIONS),
                sync.changesOfSpaces(SyncTopic.CALENDAR),
                sync.changesOfSpaces(SyncTopic.ITEMS),
            ),
            sleep?.let(::EditSleepNight),
            clock,
            calendarUndo,
            lostSpaces,
        )

    fun calendarListViewModel(): CalendarListViewModel =
        CalendarListViewModel(
            catalog,
            EditCalendars(catalog),
            changes,
            merge(sync.changes(SyncTopic.CALENDAR), sync.changesOfSpaces(SyncTopic.CALENDAR)),
            accounts,
            syncAccounts,
            lostSpaces,
        )

    fun invitationsViewModel(): InvitationsViewModel =
        InvitationsViewModel(invitations, AnswerInvitation(invitations), sync.changes(SyncTopic.INVITATIONS))

    /** [day] is the day the sheet was opened for, `YYYY-MM-DD`. */
    fun newCalendarItemViewModel(day: String): NewCalendarItemViewModel =
        NewCalendarItemViewModel(
            day,
            catalog,
            CreateCalendarItem(calendar, changes, me),
            calendarUndo,
            projects,
            me,
        )
}
