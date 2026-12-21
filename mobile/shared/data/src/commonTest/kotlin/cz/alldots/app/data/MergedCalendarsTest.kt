package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarCancellationImpact
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarTimeline
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceFeedLink
import cz.alldots.app.domain.SpaceFeedLinkCreated
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpaceProfileChange
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isEditable
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

private val DAY = CalendarDay(2026, 12, 21)
private val LATER = CalendarDay(2026, 12, 22)

private fun entry(id: String, day: CalendarDay = DAY, from: String? = null, calendarId: String? = "cal") =
    CalendarEntry(
        id = id,
        kind = CalendarEntryKind.EVENT,
        title = id,
        calendarId = calendarId,
        date = day,
        endDate = null,
        timeFrom = from?.let { ClockTime.parse(it) },
        timeTo = null,
        effectiveTo = null,
        allDay = from == null,
        status = null,
        place = null,
        readOnly = false,
        version = "1",
    )

private fun calendarInfo(id: String, name: String = "Calendar") =
    CalendarInfo(id, name, "#007AFF", true, false, false, CalendarKind.OWN, null, "v")

private fun space(id: String, name: String, role: SpaceRole = SpaceRole.EDITOR) = Space(id, role, "UTC", name, "en")

private fun windowOf(vararg entries: CalendarEntry, calendars: List<CalendarInfo> = emptyList(), pending: Int = 0) =
    RepositoryResult.Content(
        CalendarWindow(CalendarTimeline("Europe/Prague", DAY, 600, DAY, LATER, entries.toList()), calendars, pending),
    )

/** The spaces list a test sets; nothing else of the spaces API is used by the calendar. */
private class ListedSpaces(var listed: RepositoryResult<List<Space>>) : SpacesRepository {
    override suspend fun spaces() = listed

    private fun unused(): Nothing = throw UnsupportedOperationException()

    override suspend fun create(name: String): RepositoryResult<SpaceOutcome<Space>> = unused()

    override suspend fun update(spaceId: String, change: SpaceProfileChange): RepositoryResult<SpaceOutcome<Space>> =
        unused()

    override suspend fun delete(spaceId: String, name: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun members(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> = unused()

    override suspend fun invitations(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceInvitation>>> =
        unused()

    override suspend fun invite(
        spaceId: String,
        email: String,
        role: SpaceRole,
    ): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun revoke(spaceId: String, invitationId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun changeRole(spaceId: String, userId: String, role: SpaceRole) = unused()

    override suspend fun remove(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun transferOwnership(spaceId: String, userId: String): RepositoryResult<SpaceOutcome<Unit>> =
        unused()

    override suspend fun feedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLink>> = unused()

    override suspend fun replaceFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<SpaceFeedLinkCreated>> =
        unused()

    override suspend fun revokeFeedLink(spaceId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun writeThrough(spaceId: String): RepositoryResult<SpaceOutcome<Boolean>> = unused()

    override suspend fun setWriteThrough(spaceId: String, on: Boolean): RepositoryResult<SpaceOutcome<Boolean>> =
        unused()

    override suspend fun leave(spaceId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun offers(): RepositoryResult<List<SpaceInvitationOffer>> = unused()

    override suspend fun accept(invitationId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun decline(invitationId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()
}

/** One tenant's calendar: what it answers, and the writes it was asked for, each with the owner's name. */
private class ScriptedTenant(
    private val owner: String,
    var window: RepositoryResult<CalendarWindow> = windowOf(),
    var agenda: (String?) -> RepositoryResult<CalendarAgendaPage> =
        { RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)) },
    var calendars: RepositoryResult<List<CalendarInfo>> = RepositoryResult.Content(emptyList()),
    private val log: MutableList<String>,
) : CalendarRepository, CalendarAgendaRepository, CalendarCatalogRepository {
    val agendaReads = mutableListOf<String?>()

    override suspend fun window(from: CalendarDay, to: CalendarDay) = window

    override suspend fun reschedule(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        log += "$owner reschedule ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean): RepositoryResult<Unit> {
        log += "$owner done ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> {
        log += "$owner duplicate ${entry.id}"
        return RepositoryResult.Content("copy")
    }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> {
        log += "$owner delete ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        log += "$owner create ${draft.title}"
        return RepositoryResult.Content("new")
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        RepositoryResult.Content(Unit)

    override suspend fun completeTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        RepositoryResult.Content(Unit)

    override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> {
        agendaReads += cursor
        return agenda(cursor)
    }

    override suspend fun calendars() = calendars

    override suspend fun edit(calendar: CalendarInfo, change: CalendarEdit): RepositoryResult<Unit> {
        log += "$owner edit ${calendar.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun create(name: String, color: String): RepositoryResult<String> {
        log += "$owner add $name"
        return RepositoryResult.Content("added")
    }

    override suspend fun cancellationImpact(calendarId: String): RepositoryResult<CalendarCancellationImpact> =
        RepositoryResult.Content(CalendarCancellationImpact(0, 0, 0))

    override suspend fun delete(calendarId: String): RepositoryResult<Unit> {
        log += "$owner delete calendar $calendarId"
        return RepositoryResult.Content(Unit)
    }
}

class MergedCalendarsTest {
    private val log = mutableListOf<String>()
    private val own = ScriptedTenant("personal", log = log)
    private val family = ScriptedTenant("family", log = log)
    private val team = ScriptedTenant("team", log = log)
    private val spaces = ListedSpaces(
        RepositoryResult.Content(listOf(space(SPACE_A, "Family"), space(SPACE_B, "Team", SpaceRole.VIEWER))),
    )
    private val tenants = mapOf(SPACE_A to family, SPACE_B to team)

    private fun spaceOf(id: String) = tenants.getValue(id).let { SpaceCalendars(it, it, it) }

    private val calendar = MergedCalendarRepository(own, spaces, ::spaceOf)
    private val agenda = MergedCalendarAgendaRepository(own, spaces, ::spaceOf)
    private val catalog = MergedCalendarCatalogRepository(own, spaces, ::spaceOf)

    private suspend fun read(): CalendarWindow =
        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER)).value

    @Test fun `the window holds the entries of every tenant in time order each with its tenant`() = runTest {
        own.window = windowOf(
            entry("own-late", from = "18:00"),
            entry("own-allday"),
            calendars = listOf(calendarInfo("w")),
            pending = 3,
        )
        family.window = windowOf(
            entry("family-noon", from = "12:00"),
            entry("family-next", LATER),
            calendars = listOf(calendarInfo("c")),
        )
        team.window = windowOf(entry("team-early", from = "08:00"), calendars = listOf(calendarInfo("c")))

        val window = read()

        assertEquals(
            listOf("own-allday", "team-early", "family-noon", "own-late", "family-next"),
            window.timeline.entries.map { it.id },
        )
        assertEquals(
            listOf(
                Tenant.Personal,
                Tenant.Space(SPACE_B),
                Tenant.Space(SPACE_A),
                Tenant.Personal,
                Tenant.Space(SPACE_A),
            ),
            window.timeline.entries.map { it.tenant },
        )
        assertEquals(3, window.pendingInvitations)
        assertEquals(DAY, window.timeline.today)
        assertEquals(
            listOf(Tenant.Personal, Tenant.Space(SPACE_A), Tenant.Space(SPACE_B)),
            window.calendars.map { it.tenant },
        )
        assertEquals(listOf(null, "Family", "Team"), window.calendars.map { it.spaceName })
        assertTrue(window.unavailableSpaces.isEmpty())
    }

    @Test fun `a viewer's space entries cannot be edited and an editor's can`() = runTest {
        family.window = windowOf(entry("family"))
        team.window = windowOf(entry("team"))

        val entries = read().timeline.entries.associateBy { it.id }

        assertTrue(entries.getValue("family").isEditable)
        assertFalse(entries.getValue("team").isEditable)
    }

    @Test fun `a space whose timeline fails is left out and named while the others show`() = runTest {
        own.window = windowOf(entry("own"))
        family.window = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        team.window = windowOf(entry("team"))

        val window = read()

        assertEquals(listOf("own", "team"), window.timeline.entries.map { it.id })
        assertEquals(listOf("Family"), window.unavailableSpaces)
    }

    @Test fun `the personal tenant failing fails the window whatever the spaces answer`() = runTest {
        own.window = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        family.window = windowOf(entry("family"))

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), calendar.window(DAY, LATER))
    }

    @Test fun `without a space or with a spaces list that cannot be read the window is the personal one`() = runTest {
        own.window = windowOf(entry("own"))
        val expected = own.window
        spaces.listed = RepositoryResult.Content(emptyList())
        assertEquals(expected, calendar.window(DAY, LATER))

        spaces.listed = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(expected, calendar.window(DAY, LATER))
    }

    @Test fun `a write goes to the tenant of its entry and a new item to the tenant its draft names`() = runTest {
        val inFamily = entry("e1").copy(tenant = Tenant.Space(SPACE_A))
        val schedule = CalendarSchedule(LATER, null, null, null)

        calendar.reschedule(inFamily, schedule)
        calendar.reschedule(entry("e2"), schedule)
        calendar.setTaskDone(inFamily.copy(tenant = Tenant.Space(SPACE_B)), true)
        calendar.delete(inFamily)
        calendar.create(
            NewCalendarItem(CalendarEntryKind.EVENT, "New", schedule, null, null, submissionKey = "k"),
        )
        calendar.create(
            NewCalendarItem(
                CalendarEntryKind.TASK, "Shared", schedule, null, null, submissionKey = "k2",
                tenant = Tenant.Space(SPACE_A),
            ),
        )

        assertEquals(
            listOf(
                "family reschedule e1",
                "personal reschedule e2",
                "team done e1",
                "family delete e1",
                "personal create New",
                "family create Shared",
            ),
            log,
        )
    }

    @Test fun `the agenda pages each tenant with its own cursor and merges the pages by time`() = runTest {
        own.agenda = {
            when (it) {
                null -> RepositoryResult.Content(CalendarAgendaPage(listOf(entry("own-1", from = "10:00")), "own-next"))
                else -> RepositoryResult.Content(CalendarAgendaPage(listOf(entry("own-2", LATER, "09:00")), null))
            }
        }
        family.agenda = {
            RepositoryResult.Content(CalendarAgendaPage(listOf(entry("family-1", from = "08:00")), null))
        }
        team.agenda = {
            when (it) {
                null -> RepositoryResult.Content(
                    CalendarAgendaPage(listOf(entry("team-1", from = "09:00")), "team-next"),
                )
                else -> RepositoryResult.Content(CalendarAgendaPage(listOf(entry("team-2", LATER, "07:00")), null))
            }
        }

        val first = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null)).value
        assertEquals(listOf("family-1", "team-1", "own-1"), first.entries.map { it.id })
        assertEquals(listOf(null, null, null), listOf(own, family, team).map { it.agendaReads.single() })

        val second = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, first.nextCursor)).value
        assertEquals(listOf("team-2", "own-2"), second.entries.map { it.id })
        assertEquals(listOf("own-next"), own.agendaReads.drop(1))
        assertEquals(listOf("team-next"), team.agendaReads.drop(1))
        assertEquals(1, family.agendaReads.size, "A tenant at its end is not asked again")
        assertEquals(null, second.nextCursor)
    }

    @Test fun `an agenda page of a space that fails is left out and named and a personal failure fails the page`() =
        runTest {
            own.agenda = { RepositoryResult.Content(CalendarAgendaPage(listOf(entry("own")), null)) }
            family.agenda = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            team.agenda = { RepositoryResult.Content(CalendarAgendaPage(listOf(entry("team")), null)) }

            val page = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null)).value
            assertEquals(listOf("own", "team"), page.entries.map { it.id })
            assertEquals(listOf("Family"), page.unavailableSpaces)

            own.agenda = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), agenda.page(DAY, null))
            assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), agenda.page(DAY, "not a cursor"))
        }

    @Test fun `a page that continues cursors fails when the spaces list cannot be read and drops a lost space`() =
        runTest {
            fun pageOf(id: String, cursor: String?) =
                RepositoryResult.Content(
                    CalendarAgendaPage(listOf(entry("$id-${cursor ?: 1}")), "next".takeIf { cursor == null }),
                )
            own.agenda = { pageOf("own", it) }
            family.agenda = { pageOf("family", it) }
            val first = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null)).value

            spaces.listed = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), agenda.page(DAY, first.nextCursor))

            spaces.listed = RepositoryResult.Content(listOf(space(SPACE_B, "Team", SpaceRole.VIEWER)))
            val rest = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, first.nextCursor)).value
            assertEquals(listOf("own-next"), rest.entries.map { it.id })
            assertTrue(rest.unavailableSpaces.isEmpty())
        }

    @Test fun `the calendars list holds the personal calendars then each space's and edits go to their tenant`() =
        runTest {
            own.calendars = RepositoryResult.Content(listOf(calendarInfo("mine")))
            family.calendars = RepositoryResult.Content(listOf(calendarInfo("shared", "Home")))
            team.calendars = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            val calendars = assertIs<RepositoryResult.Content<List<CalendarInfo>>>(catalog.calendars()).value

            assertEquals(listOf("mine", "shared"), calendars.map { it.id })
            assertEquals(listOf(Tenant.Personal, Tenant.Space(SPACE_A)), calendars.map { it.tenant })
            assertEquals("Family", calendars[1].spaceName)

            catalog.edit(calendars[0], CalendarEdit(hidden = true))
            catalog.edit(calendars[1], CalendarEdit(hidden = true))
            catalog.create("Extra", "#FF3B30")
            catalog.delete("mine")
            assertEquals(
                listOf(
                    "personal edit mine",
                    "family edit shared",
                    "personal add Extra",
                    "personal delete calendar mine",
                ),
                log,
            )
        }

    @Test fun `a viewer's space calendars are marked read-only and take no new event`() =
        runTest {
            family.calendars = RepositoryResult.Content(listOf(calendarInfo("shared", "Home")))
            team.calendars = RepositoryResult.Content(listOf(calendarInfo("viewed", "Board")))

            val calendars = assertIs<RepositoryResult.Content<List<CalendarInfo>>>(catalog.calendars()).value

            assertEquals(listOf(false, true), calendars.map { it.memberReadOnly })
            assertEquals(listOf("shared"), calendars.filter { it.takesNewEvents }.map { it.id })
        }
}
