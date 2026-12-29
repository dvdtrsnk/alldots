package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AcceptedInvitation
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarCancellationImpact
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarTimeline
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CreateCalendarItem
import cz.alldots.app.domain.EditCalendarEntry
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LoadCalendarWindow
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceFeedLink
import cz.alldots.app.domain.SpaceFeedLinkCreated
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isEditable
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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

private const val PRAGUE = "Europe/Prague"
private const val LONDON = "Europe/London"

private fun space(id: String, name: String, role: SpaceRole = SpaceRole.EDITOR, zone: String = PRAGUE) =
    Space(id, role, zone, SpaceProject("p-$id", name))

/** A space of the shared project [project], named apart from it. */
private fun sharedSpace(id: String, project: String, role: SpaceRole = SpaceRole.EDITOR) =
    Space(id, role, PRAGUE, SpaceProject(project, project))

private fun treeOf(vararg projects: ProjectNode): RepositoryResult<ProjectTree> =
    RepositoryResult.Content(ProjectTree.of(projects.toList()))

private fun noTree() = treeOf()

/** An api the calendars with spaces batch their reads over; the scripted tenants send nothing through it. */
private fun unusedApi() = Recorder { json("{}") }.api

private fun windowOf(
    vararg entries: CalendarEntry,
    calendars: List<CalendarInfo> = emptyList(),
    pending: Int = 0,
    zone: String = PRAGUE,
) = RepositoryResult.Content(
    CalendarWindow(CalendarTimeline(zone, DAY, 600, DAY, LATER, entries.toList()), calendars, pending),
)

private fun personalSchema(zone: String? = PRAGUE): RepositoryResult<CollectionSchema> =
    RepositoryResult.Content(CollectionSchema("$DAY", emptyList(), zone))

/** The spaces list a test sets; nothing else of the spaces API is used by the calendar. */
private class ListedSpaces(var listed: RepositoryResult<List<Space>>) : SpacesRepository {
    override suspend fun spaces() = listed

    private fun unused(): Nothing = throw UnsupportedOperationException()

    override suspend fun members(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> = unused()

    override suspend fun currentMembers(spaceId: String): RepositoryResult<SpaceOutcome<List<SpaceMember>>> = unused()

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

    override suspend fun writeThrough(spaceId: String): RepositoryResult<SpaceOutcome<CalendarWriteThrough>> =
        unused()

    override suspend fun setWriteThrough(
        spaceId: String,
        on: Boolean,
    ): RepositoryResult<SpaceOutcome<CalendarWriteThrough>> = unused()

    override suspend fun leave(spaceId: String): RepositoryResult<SpaceOutcome<Unit>> = unused()

    override suspend fun offers(): RepositoryResult<List<SpaceInvitationOffer>> = unused()

    override suspend fun accept(invitationId: String): RepositoryResult<SpaceOutcome<AcceptedInvitation>> =
        unused()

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
    val agendaDays = mutableListOf<CalendarDay>()
    val ranges = mutableListOf<Pair<CalendarDay, CalendarDay>>()

    /** The entry and the schedule each write that gives an entry a schedule was handed. */
    val scheduled = mutableListOf<Pair<CalendarEntry, CalendarSchedule>>()
    val drafts = mutableListOf<NewCalendarItem>()

    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
        ranges += from to to
        return window
    }

    val shown = mutableListOf<CalendarSchedule>()

    override suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<Unit> {
        log += "$owner reschedule ${entry.id}"
        scheduled += entry to schedule
        over?.let { shown += it }
        return RepositoryResult.Content(Unit)
    }

    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<String> {
        scheduled += entry to schedule
        over?.let { shown += it }
        return RepositoryResult.Content("series")
    }

    override suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        scheduled += trace to schedule
        return RepositoryResult.Content(Unit)
    }

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        scheduled += task to schedule
        return RepositoryResult.Content(Unit)
    }

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String?): RepositoryResult<Unit> {
        log += "$owner done ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> {
        log += "$owner duplicate ${entry.id}"
        scheduled += entry to schedule
        return RepositoryResult.Content("copy")
    }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> {
        log += "$owner delete ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        log += "$owner create ${draft.title}"
        drafts += draft
        return RepositoryResult.Content("new")
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        RepositoryResult.Content(Unit)

    override suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> =
        RepositoryResult.Content(Unit)

    override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> {
        agendaReads += cursor
        agendaDays += from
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

    override suspend fun lastingId(id: String): String = "$owner lasting $id"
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

    private val zones = SpaceZones(spaces::spaces) { personalSchema() }
    private var projects = noTree()
    private var projectReads = 0
    private val itemTenants = ItemTenants()
    private val api = unusedApi()
    private val readProjects: suspend () -> RepositoryResult<ProjectTree> = { projects.also { projectReads += 1 } }
    private val calendar =
        MergedCalendarRepository(own, spaces, zones, ::spaceOf, readProjects, api, itemTenants)
    private val agenda =
        MergedCalendarAgendaRepository(own, spaces, zones, ::spaceOf, readProjects, api, itemTenants)
    private val catalog = MergedCalendarCatalogRepository(own, spaces, ::spaceOf, readProjects, api)

    private suspend fun read(): CalendarWindow =
        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER)).value

    private suspend fun agendaPage(): CalendarAgendaPage =
        assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null)).value

    private fun shared(vararg projects: String) {
        spaces.listed = RepositoryResult.Content(
            listOf(SPACE_A, SPACE_B).zip(projects.toList()).map { (space, project) -> sharedSpace(space, project) },
        )
    }

    @Test fun `what is shared with a project keeps its place and takes only its tenant and its colour`() = runTest {
        fun item(id: String, day: CalendarDay, from: String?, kind: CalendarEntryKind = CalendarEntryKind.EVENT) =
            entry(id, day, from).copy(kind = kind, projectId = "house", projectColor = "#222222")
        val repeating = item("series@$DAY", DAY, "09:00").copy(seriesId = "series", occurrenceDate = DAY)
        val overnight = item("night", DAY, "23:00").copy(endDate = LATER, timeTo = ClockTime.parse("01:00"))
        val items = listOf(
            item("all-day", DAY, null),
            repeating,
            item("task", DAY, "10:00", CalendarEntryKind.TASK),
            overnight,
            item("later", LATER, "08:00"),
        )
        own.window = windowOf(*items.toTypedArray())
        own.agenda = { RepositoryResult.Content(CalendarAgendaPage(items, null)) }
        spaces.listed = RepositoryResult.Content(emptyList())
        val before = read().timeline.entries to agendaPage().entries
        assertEquals(0, projectReads)

        own.window = windowOf()
        own.agenda = { RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)) }
        family.window = windowOf(*items.toTypedArray())
        family.agenda = { RepositoryResult.Content(CalendarAgendaPage(items, null)) }
        shared("house")
        listOf(
            null to "#222222",
            "#111111" to "#111111",
        ).forEach { (area, color) ->
            projects = treeOf(ProjectNode("house", "House", null, color = "#333333", areaColor = area))
            fun List<CalendarEntry>.theirs() = map { it.copy(tenant = Tenant.Space(SPACE_A), projectColor = color) }

            assertEquals(before.first.theirs(), read().timeline.entries, "area=$area")
            assertEquals(before.second.theirs(), agendaPage().entries, "area=$area")
        }
    }

    @Test fun `an entry without an answered colour takes its project's and one of an unread tree keeps its own`() =
        runTest {
            shared("house")
            family.window = windowOf(entry("event").copy(projectId = "house"))
            projects = treeOf(ProjectNode("house", "House", null, color = "#333333"))
            assertEquals("#333333", read().timeline.entries.single().projectColor)

            projects = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            family.window = windowOf(entry("event").copy(projectId = "house", projectColor = "#222222"))
            assertEquals("#222222", read().timeline.entries.single().projectColor)
        }

    @Test fun `an item two tenants answer is shown once as the space has it and its tenant is learned`() = runTest {
        shared("house", "garden")
        val kept = entry("moved", from = "09:00")
        val moved = kept.copy(title = "as the space has it")
        own.window = windowOf(kept, entry("mine"), entry("series@$DAY"))
        own.agenda = { RepositoryResult.Content(CalendarAgendaPage(listOf(kept), null)) }
        family.window = windowOf(moved)
        family.agenda = { RepositoryResult.Content(CalendarAgendaPage(listOf(moved), null)) }
        val space = Tenant.Space(SPACE_A)

        assertEquals(
            listOf("mine" to Tenant.Personal, "series@$DAY" to Tenant.Personal, "moved" to space),
            read().timeline.entries.map { it.id to it.tenant },
        )
        assertEquals(listOf(moved.copy(tenant = space)), agendaPage().entries)
        assertEquals(space, itemTenants.of("moved"))
        assertEquals(Tenant.Personal, itemTenants.of("mine", space))
        assertEquals(space, itemTenants.of("series@$DAY", space))
    }

    @Test fun `a new item and a copy are learned in their tenant before the answer`() = runTest {
        shared("house")
        read()
        val space = Tenant.Space(SPACE_A)
        val event = entry("theirs", from = "09:00").copy(tenant = space)

        val made = assertIs<RepositoryResult.Content<String>>(
            calendar.create(
                NewCalendarItem(
                    CalendarEntryKind.EVENT, "New", event.schedule, null, null, submissionKey = "k", tenant = space,
                ),
            ),
        ).value
        val copy = assertIs<RepositoryResult.Content<String>>(calendar.duplicate(event, event.schedule)).value

        assertEquals(listOf(space, space), listOf(itemTenants.of(made), itemTenants.of(copy)))
    }

    @Test fun `a shared project names what could not be read and the rest is shown`() = runTest {
        shared("house")
        own.window = windowOf(entry("mine"))
        family.window = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        family.agenda = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        val window = read()
        assertEquals(listOf("mine"), window.timeline.entries.map { it.id })
        assertEquals(listOf("house"), window.unavailableSpaces)
        assertEquals(listOf("house"), agendaPage().unavailableSpaces)

        own.window = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertIs<RepositoryResult.Failure>(calendar.window(DAY, LATER))
    }

    @Test fun `the calendar of a shared project has its name and colour and orange without one`() = runTest {
        family.calendars = RepositoryResult.Content(listOf(calendarInfo("c")))
        shared("house")
        val home = Tenant.Space(SPACE_A)
        listOf(
            treeOf(
                ProjectNode("house", "House", null, color = "#333333", tenant = home, areaColor = "#111111"),
            ) to "#111111",
            treeOf(ProjectNode("house", "House", null, color = "#333333", tenant = home)) to "#333333",
            treeOf(ProjectNode("house", "House", null, tenant = home)) to "#FF9500",
            noTree() to "#FF9500",
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to "#FF9500",
        ).forEach { (tree, color) ->
            projects = tree
            val listed = assertIs<RepositoryResult.Content<List<CalendarInfo>>>(catalog.calendars()).value.single()

            val shown = listOf(listed.spaceName, listed.color)
            assertEquals(listOf("house", color), shown)
        }
    }

    @Test fun `a calendar added without a connection gets the id the personal tenant gave it`() = runTest {
        assertEquals("personal lasting made", catalog.lastingId("made"))
    }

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
        // The team was read as far as 09:00 and has more, so the person's 10:00 waits.
        assertEquals(listOf("family-1", "team-1"), first.entries.map { it.id })
        assertEquals(listOf(null, null, null), listOf(own, family, team).map { it.agendaReads.single() })

        val second = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, first.nextCursor)).value
        assertEquals(listOf("own-1"), second.entries.map { it.id })

        val third = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, second.nextCursor)).value
        assertEquals(listOf("team-2", "own-2"), third.entries.map { it.id })
        assertEquals(listOf(null, "own-next"), own.agendaReads.drop(1), "The page with the held entry is read again")
        assertEquals(listOf("team-next", "team-next"), team.agendaReads.drop(1))
        assertEquals(1, family.agendaReads.size, "A tenant at its end is not asked again")
        assertEquals(null, third.nextCursor)
    }

    /** Every page from [DAY] on, each as the ids it lists. */
    private suspend fun agendaPages(): List<List<String>> {
        val pages = mutableListOf<List<String>>()
        var cursor: String? = null
        do {
            val page = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, cursor)).value
            pages += page.entries.map { it.id }
            cursor = page.nextCursor
        } while (cursor != null)
        return pages
    }

    private fun pagesOf(vararg pages: List<CalendarEntry>): (String?) -> RepositoryResult<CalendarAgendaPage> = {
        val at = it?.toInt() ?: 0
        val next = (at + 1).toString().takeIf { at < pages.lastIndex }
        RepositoryResult.Content(CalendarAgendaPage(pages[at], next))
    }

    private fun day(number: Int) = CalendarDay(2026, 12, 20 + number)

    private fun on(id: String, number: Int) = entry(id, day(number))

    @Test fun `no page lists what comes after the last entry read of a tenant with a further page`() = runTest {
        data class Case(
            val name: String,
            val personal: List<List<CalendarEntry>>,
            val shared: List<List<CalendarEntry>>,
            val expected: List<List<String>>,
        )
        val cases = listOf(
            Case(
                "the personal tenant ends its first page on day 5",
                listOf(listOf(on("own-1", 1), on("own-5", 5)), listOf(on("own-7", 7))),
                listOf(listOf(on("team-3", 3), on("team-9", 9))),
                listOf(listOf("own-1", "team-3", "own-5"), listOf("own-7", "team-9")),
            ),
            Case(
                "a page without an entry is read over",
                listOf(listOf(on("own-1", 1), on("own-2", 2)), emptyList(), listOf(on("own-4", 4))),
                listOf(listOf(on("team-3", 3))),
                listOf(listOf("own-1", "own-2"), listOf("team-3", "own-4")),
            ),
            Case(
                "both tenants have further pages",
                listOf(listOf(on("own-2", 2), on("own-6", 6)), listOf(on("own-8", 8))),
                listOf(listOf(on("team-1", 1), on("team-4", 4)), listOf(on("team-7", 7))),
                listOf(listOf("team-1", "own-2", "team-4"), listOf("own-6"), listOf("team-7", "own-8")),
            ),
        )
        cases.forEach { case ->
            own.agenda = pagesOf(*case.personal.toTypedArray())
            family.agenda = pagesOf(emptyList())
            team.agenda = pagesOf(*case.shared.toTypedArray())

            assertEquals(case.expected, agendaPages(), case.name)
        }
    }

    @Test fun `a project that fails holds nothing back`() = runTest {
        own.agenda = pagesOf(listOf(on("own-9", 9)))
        family.agenda = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        team.agenda = pagesOf(listOf(on("team-3", 3)))

        assertEquals(listOf(listOf("team-3", "own-9")), agendaPages())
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

    @Test fun `a birthday of a copy of the person's own is listed once from the original`() = runTest {
        fun birthday(person: String) = entry("birthday:$person:2026").copy(kind = CalendarEntryKind.BIRTHDAY)
        own.window = windowOf(birthday("original"))
        own.agenda = { RepositoryResult.Content(CalendarAgendaPage(listOf(birthday("original")), null)) }
        family.window = windowOf(birthday("copy"), birthday("theirs"))
        family.agenda = {
            RepositoryResult.Content(CalendarAgendaPage(listOf(birthday("copy"), birthday("theirs")), null))
        }
        var asked = 0
        val copies: suspend () -> Set<String> = { setOf("copy").also { asked += 1 } }
        val window = MergedCalendarRepository(own, spaces, zones, ::spaceOf, readProjects, api, itemTenants, copies)
        val pages =
            MergedCalendarAgendaRepository(own, spaces, zones, ::spaceOf, readProjects, api, itemTenants, copies)
        val listed = listOf("birthday:original:2026", "birthday:theirs:2026")

        val content = assertIs<RepositoryResult.Content<CalendarWindow>>(window.window(DAY, LATER)).value
        assertEquals(listed, content.timeline.entries.map { it.id }.sorted())
        val page = assertIs<RepositoryResult.Content<CalendarAgendaPage>>(pages.page(DAY, null)).value
        assertEquals(listed, page.entries.map { it.id }.sorted())
        assertEquals(2, asked)

        family.window = windowOf(entry("event"))
        window.window(DAY, LATER)
        assertEquals(2, asked)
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

/** The merged calendar of a person in Prague with a space in London and one in their own zone. */
class MergedCalendarZonesTest {
    private val own = ScriptedTenant("personal", log = mutableListOf())
    private val london = ScriptedTenant("london", windowOf(zone = LONDON), log = mutableListOf())
    private val home = ScriptedTenant("home", log = mutableListOf())
    private val spaces = ListedSpaces(
        RepositoryResult.Content(listOf(space(SPACE_A, "London", zone = LONDON), space(SPACE_B, "Home"))),
    )
    private var schema = personalSchema()
    private val zones = SpaceZones(spaces::spaces) { schema }
    private val inLondon = Tenant.Space(SPACE_A)

    private fun spaceOf(id: String) = (if (id == SPACE_A) london else home).let { SpaceCalendars(it, it, it) }

    private val itemTenants = ItemTenants()
    private val api = unusedApi()
    private val calendar =
        MergedCalendarRepository(own, spaces, zones, ::spaceOf, { noTree() }, api, itemTenants)
    private val agenda =
        MergedCalendarAgendaRepository(own, spaces, zones, ::spaceOf, { noTree() }, api, itemTenants)

    private fun timed(
        id: String,
        from: String,
        to: String? = null,
        day: CalendarDay = DAY,
        kind: CalendarEntryKind = CalendarEntryKind.EVENT,
    ) = entry(id, day, from).copy(
        kind = kind,
        timeTo = to?.let(ClockTime::parse),
        effectiveTo = ClockTime.parse(to ?: "23:59"),
    )

    private fun times(from: String, to: String? = null, day: CalendarDay = DAY) =
        CalendarSchedule(day, null, ClockTime.parse(from), to?.let(ClockTime::parse))

    private suspend fun read(from: CalendarDay = DAY, to: CalendarDay = LATER): CalendarWindow =
        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(from, to)).value

    private suspend fun page(from: CalendarDay = DAY, cursor: String? = null): CalendarAgendaPage =
        assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(from, cursor)).value

    private fun agendaOf(vararg entries: CalendarEntry, next: String? = null) =
        RepositoryResult.Content(CalendarAgendaPage(entries.toList(), next))

    private fun List<CalendarEntry>.shown() = map { Triple(it.id, it.date, "${it.timeFrom}-${it.timeTo}") }

    @Test fun `a space's times are the person's in the window and in the agenda and are ordered by them`() = runTest {
        val mine = timed("mine", "15:30", "16:30")
        val theirs = arrayOf(timed("theirs", "15:00", "16:00"), entry("all-day"))
        own.window = windowOf(mine)
        london.window = windowOf(*theirs, zone = LONDON)
        own.agenda = { agendaOf(mine) }
        london.agenda = { agendaOf(*theirs) }

        val expected = listOf(
            Triple("all-day", DAY, "null-null"),
            Triple("mine", DAY, "15:30-16:30"),
            Triple("theirs", DAY, "16:00-17:00"),
        )
        assertEquals(expected, read().timeline.entries.shown())
        assertEquals(expected, page().entries.shown())
    }

    @Test fun `an event without an end starts at the person's time and still lasts through its day`() = runTest {
        london.window = windowOf(timed("open", "15:00"), zone = LONDON)

        val open = read().timeline.entries.single()

        assertEquals(times("16:00"), open.schedule)
        assertEquals(ClockTime.parse("23:59"), open.effectiveTo)
    }

    @Test fun `an event that is on another day here is in the window and the agenda of that day`() = runTest {
        val dayBefore = DAY.plusDays(-1)
        val late = arrayOf(
            timed("ended", "15:00", "16:00", dayBefore),
            timed("before", "23:30", "23:45", dayBefore),
            timed("same", "23:30", "23:45"),
        )
        london.window = windowOf(*late, zone = LONDON)
        london.agenda = { agendaOf(*late, next = "more".takeIf { _ -> it == null }) }

        assertEquals(
            listOf(Triple("before", DAY, "00:30-00:45")),
            read(DAY, DAY).timeline.entries.shown(),
        )
        assertEquals(listOf(dayBefore to LATER), london.ranges)

        val first = page()
        assertEquals(
            listOf(Triple("before", DAY, "00:30-00:45"), Triple("same", LATER, "00:30-00:45")),
            first.entries.shown(),
        )
        page(cursor = first.nextCursor)
        assertEquals(listOf(dayBefore, dayBefore), london.agendaDays, "Every page of a space asks from the same day")
    }

    @Test fun `personal items and those of a space in the same zone are read and written as they are`() = runTest {
        val outside = timed("theirs", "23:30", day = LATER.plusDays(1))
        own.window = windowOf(timed("mine", "15:00"))
        home.window = windowOf(outside)
        home.agenda = { agendaOf(timed("listed", "15:00")) }
        val inHome = Tenant.Space(SPACE_B)

        assertEquals(
            listOf(timed("mine", "15:00"), outside.copy(tenant = inHome)),
            read().timeline.entries,
        )
        assertEquals(listOf(DAY to LATER), home.ranges)
        assertEquals(listOf(timed("listed", "15:00").copy(tenant = inHome)), page().entries)
        assertEquals(listOf(DAY), home.agendaDays)

        listOf(Tenant.Personal to own, inHome to home).forEach { (tenant, repository) ->
            val item = timed("item", "10:00").copy(tenant = tenant)
            calendar.reschedule(item, times("15:00", "16:00"))
            assertEquals(listOf(item to times("15:00", "16:00")), repository.scheduled)
            val draft = draftAt(times("00:30"), CalendarRepeat.WEEKDAYS).copy(tenant = tenant)
            calendar.create(draft)
            assertEquals(listOf(draft), repository.drafts)
        }
    }

    @Test fun `a space whose timeline names an unknown zone is named and the others show`() = runTest {
        own.window = windowOf(entry("mine"))
        london.window = windowOf(entry("theirs"), calendars = listOf(calendarInfo("c")), zone = "Mars/Olympus")
        home.window = windowOf(entry("home"))

        val window = read()

        assertEquals(listOf("mine", "home"), window.timeline.entries.map { it.id })
        assertEquals(listOf("London"), window.unavailableSpaces)
        assertTrue(window.calendars.isEmpty())
        val theirs = timed("theirs", "10:00").copy(tenant = inLondon)
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), calendar.reschedule(theirs, times("15:00")))
        assertTrue(london.scheduled.isEmpty())
    }

    @Test fun `the zones of the timelines decide when the spaces list names an older one`() = runTest {
        spaces.listed = RepositoryResult.Content(listOf(space(SPACE_A, "London")))
        london.window = windowOf(timed("theirs", "15:00"), zone = LONDON)

        assertEquals(listOf(times("16:00")), read().timeline.entries.map { it.schedule })
        assertEquals(listOf(DAY to LATER), london.ranges)
        calendar.reschedule(timed("theirs", "16:00").copy(tenant = inLondon), times("15:00"))
        assertEquals(listOf(times("14:00")), london.scheduled.map { it.second })
    }

    @Test fun `every write of a schedule gives the space its own times with and without a window read before`() =
        runTest {
            val event = timed("event", "11:00", "12:00").copy(tenant = inLondon)
            val task = event.copy(id = "task", kind = CalendarEntryKind.TASK)
            val target = times("15:00", "16:00")
            listOf(false, true).forEach { read ->
                if (read) read()
                london.scheduled.clear()
                london.drafts.clear()

                calendar.reschedule(event, target)
                calendar.rescheduleFollowing(event, target)
                calendar.duplicate(event, target)
                calendar.pullTaskOutOfEvents(task, target)
                calendar.create(draftAt(target))

                assertEquals(List(4) { times("14:00", "15:00") }, london.scheduled.map { it.second }, "read=$read")
                assertEquals(List(4) { times("10:00", "11:00") }, london.scheduled.map { it.first.schedule })
                assertEquals(times("14:00", "15:00"), london.drafts.single().schedule)
            }
        }

    @Test fun `what a write past the repository sends is on the clock of the entry's tenant`() = runTest {
        val event = timed("event", "11:00", "12:00").copy(tenant = inLondon)
        val mine = timed("mine", "11:00", "12:00")

        assertEquals(times("14:00", "15:00"), calendar.storedSchedule(event, times("15:00", "16:00")))
        assertEquals(times("15:00"), calendar.storedSchedule(mine, times("15:00")))
        schema = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(times("15:00"), calendar.storedSchedule(event, times("15:00")))
    }

    @Test fun `where the person moved an entry from is given to the space in its own times`() = runTest {
        val event = timed("event", "11:00", "12:00").copy(tenant = inLondon)
        val target = times("15:00", "16:00")
        calendar.reschedule(event, target, over = times("13:00", "14:00"))
        calendar.rescheduleFollowing(event, target, over = times("00:30", day = LATER))
        calendar.reschedule(event, target)
        calendar.rescheduleFollowing(event, target)
        assertEquals(listOf(times("12:00", "13:00"), times("23:30")), london.shown)
    }

    @Test fun `a write whose zones are not known fails and sends nothing`() = runTest {
        val event = timed("event", "11:00").copy(tenant = inLondon)
        schema = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), calendar.reschedule(event, times("15:00")))
        schema = personalSchema(zone = null)
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), calendar.create(draftAt(times("15:00"))))
        assertTrue(london.scheduled.isEmpty() && london.drafts.isEmpty())
    }

    @Test fun `a changed time of a trace names its stored day and another day is refused`() = runTest {
        val stored = timed("trace", "23:30", "23:45", kind = CalendarEntryKind.TRACE)
        london.window = windowOf(stored, zone = LONDON)
        val shown = read().timeline.entries.single()
        assertEquals(LATER, shown.date)

        assertIs<RepositoryResult.Content<Unit>>(calendar.setTraceDayTime(shown, times("00:15", day = LATER)))
        val cleared = CalendarSchedule(LATER, null, null, null)
        assertIs<RepositoryResult.Content<Unit>>(calendar.setTraceDayTime(shown, cleared))
        assertEquals(listOf(DAY, DAY), london.scheduled.map { it.first.date })
        assertEquals(
            listOf(times("23:15"), CalendarSchedule(DAY, null, null, null)),
            london.scheduled.map { it.second },
        )

        assertEquals(
            RepositoryResult.Failure(FailureKind.REJECTED),
            calendar.setTraceDayTime(shown, times("15:00", day = LATER)),
        )
        assertEquals(2, london.scheduled.size)
    }

    private fun draftAt(schedule: CalendarSchedule, repeat: CalendarRepeat = CalendarRepeat.NEVER) = NewCalendarItem(
        CalendarEntryKind.EVENT, "Dinner", schedule, null, null, repeat = repeat, submissionKey = "k",
        repeatEnd = CalendarDay(2027, 2, 2).takeIf { repeat != CalendarRepeat.NEVER }, tenant = inLondon,
    )

    @Test fun `a new weekly event is handed over from the day it has in the space`() = runTest {
        calendar.create(draftAt(times("00:30", "00:45", LATER), CalendarRepeat.WEEKLY))

        val handed = london.drafts.single()
        assertEquals(times("23:30", "23:45", DAY), handed.schedule)
        assertEquals(CalendarDay(2027, 2, 1), handed.repeatEnd)
    }

    @Test fun `the calendar is told of a new item at the time the person chose`() = runTest {
        val changes = CalendarChanges()
        val told = mutableListOf<CalendarEntry>()
        val collecting = launch(start = CoroutineStart.UNDISPATCHED) { changes.created.collect { told += it } }

        val chosen = listOf(times("15:00", "16:00"), times("00:30", "00:45", LATER))
        CreateCalendarItem(calendar, changes)(draftAt(chosen[0]))
        CreateCalendarItem(calendar, changes)(draftAt(chosen[1], CalendarRepeat.WEEKLY))
        testScheduler.advanceUntilIdle()

        assertEquals(listOf(times("14:00", "15:00"), times("23:30", "23:45")), london.drafts.map { it.schedule })
        assertEquals(chosen, told.map { it.schedule })
        assertEquals(listOf(null, DAY), told.map { it.occurrenceDate })
        collecting.cancel()
    }

    @Test fun `a task cut at the end of the day keeps its stored end in a write that keeps its times`() = runTest {
        val stored = timed("task", "22:30", "23:30", kind = CalendarEntryKind.TASK)
        london.window = windowOf(stored, zone = LONDON)
        val shown = read().timeline.entries.single()
        assertEquals(times("23:30", "24:00"), shown.schedule)
        val party = timed("party", "20:00", "21:00").copy(tenant = inLondon)

        EditCalendarEntry(calendar).moveToEvent(shown, party, emptyList())
        EditCalendarEntry(calendar).pullOutOfEvents(shown, shown.schedule)
        EditCalendarEntry(calendar).duplicate(shown, shown.schedule)
        EditCalendarEntry(calendar).reschedule(shown, times("10:00", "10:30"))

        assertEquals(List(4) { stored.schedule }, london.scheduled.map { it.first.schedule })
        assertEquals(
            List(3) { stored.schedule } + times("09:00", "09:30"),
            london.scheduled.map { it.second },
        )
    }

    @Test fun `a repetition the space cannot name the days of is refused and sends nothing`() = runTest {
        listOf(
            LATER to CalendarRepeat.WEEKDAYS,
            CalendarDay(2026, 12, 1) to CalendarRepeat.MONTHLY,
            CalendarDay(2026, 12, 30) to CalendarRepeat.MONTHLY,
        ).forEach { (day, repeat) ->
            london.drafts.clear()
            assertEquals(
                RepositoryResult.Failure(FailureKind.REJECTED),
                calendar.create(draftAt(times("00:30", day = day), repeat)),
                "$repeat $day",
            )
            assertTrue(london.drafts.isEmpty())

            assertIs<RepositoryResult.Content<String>>(calendar.create(draftAt(times("15:00", day = day), repeat)))
            assertEquals(times("14:00", day = day), london.drafts.single().schedule)
        }
    }

    @Test fun `a space whose last read failed is written by the zones known now`() = runTest {
        london.window = windowOf(zone = "UTC")
        read()
        london.window = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        read()
        schema = personalSchema(zone = "Europe/Helsinki")

        calendar.reschedule(timed("theirs", "10:00").copy(tenant = inLondon), times("15:00"))

        assertEquals(listOf(times("13:00")), london.scheduled.map { it.second })
    }

    @Test fun `the personal zone is the one the schema of the server names`() {
        listOf(
            """"timezone":"$PRAGUE",""" to PRAGUE,
            """"timezone":"",""" to null,
            "" to null,
        ).forEach { (wire, zone) ->
            val schema = ApiJson.decodeFromString<SchemaDto>("""{"tenant":{$wire"today":"$DAY"},"databases":[]}""")
            assertEquals(zone, schema.toDomain().timezone, wire)
        }
    }

    @Test fun `without the personal zone the agenda is the personal one and names the spaces`() = runTest {
        own.agenda = { agendaOf(entry("mine")) }
        listOf(personalSchema(zone = null), RepositoryResult.Failure(FailureKind.UNAVAILABLE)).forEach { read ->
            schema = read

            val page = page()

            assertEquals(listOf("mine"), page.entries.map { it.id })
            assertEquals(listOf("London", "Home"), page.unavailableSpaces)
        }
        assertTrue(london.agendaReads.isEmpty() && home.agendaReads.isEmpty())
    }

    @Test fun `a holiday every tenant answers is the personal one alone and its calendar hides it`() = runTest {
        fun derived(id: String, kind: CalendarEntryKind, calendarId: String? = null) =
            entry(id, calendarId = calendarId).copy(kind = kind)
        val holidays = calendarInfo("h").copy(kind = CalendarKind.SYSTEM, systemKey = "holidaysCz")
        own.window = windowOf(derived("holiday", CalendarEntryKind.HOLIDAY, "h"), calendars = listOf(holidays))
        listOf(london, home).forEach { tenant ->
            tenant.window = windowOf(
                derived("holiday", CalendarEntryKind.HOLIDAY),
                derived("birthday", CalendarEntryKind.BIRTHDAY),
                derived("trace", CalendarEntryKind.TRACE),
                derived("task", CalendarEntryKind.TASK),
                entry("event"),
                zone = if (tenant === london) LONDON else PRAGUE,
            )
        }

        val entries = read().timeline.entries
        assertEquals(listOf(Tenant.Personal), entries.filter { it.id == "holiday" }.map { it.tenant })
        assertEquals(
            listOf("birthday", "event", "task", "trace").flatMap { listOf(it, it) },
            entries.filter { it.tenant != Tenant.Personal }.map { it.id }.sorted(),
        )

        own.window = windowOf(
            derived("holiday", CalendarEntryKind.HOLIDAY, "h"),
            calendars = listOf(holidays.copy(hidden = true)),
        )
        val shown = assertIs<RepositoryResult.Content<CalendarWindow>>(LoadCalendarWindow(calendar)(DAY, LATER)).value
        assertTrue(shown.timeline.entries.none { it.kind == CalendarEntryKind.HOLIDAY })
    }
}

internal const val SHARED_PROJECTS = 50

/** A server of 50 shared projects that holds nothing in them; it counts the batches and the requests sent alone. */
internal class FiftyProjectsServer(dispatcher: CoroutineDispatcher, var shared: Int = SHARED_PROJECTS) {
    var batches = 0
    val alone = mutableListOf<String>()

    val engine = MockEngine(
        MockEngineConfig().apply {
            this.dispatcher = dispatcher
            addHandler { request -> answer(request) }
        },
    )

    private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
        val path = request.url.encodedPath
        if (path != "/api/batch-read") {
            alone += path
            return json(body(path.replace(SPACE_PREFIX, "")))
        }
        batches += 1
        val body = checkNotNull(parseJsonObject(request.body.toByteArray().decodeToString())) {
            "batch body is not a JSON object"
        }
        val entries = body.getValue("entries").jsonArray
        val answers = entries.joinToString(",") { entry ->
            val asked = entry.jsonObject.getValue("path").jsonPrimitive.content.substringBefore('?')
            """{"status":200,"body":${body(asked)}}"""
        }
        return json("""{"entries":[$answers]}""")
    }

    private fun body(path: String): String = when {
        path == "/api/spaces" -> (0 until shared).joinToString(",", """{"spaces":[""", "]}") {
            """{"id":"space-$it","role":"editor","timezone":"$PRAGUE","name":"S","locale":"en",""" +
                """"project":{"id":"project-$it","name":"P$it"}}"""
        }
        path == "/api/shared-projects/places" -> """{"places":[]}"""
        path == "/api/schema" ->
            """{"databases":[{"databaseId":"calendars","key":"calendars"},""" +
                """{"databaseId":"projects","key":"projects"}]}"""
        path == "/api/databases" -> """{"databases":[{"id":"projects","key":"projects"}]}"""
        path == "/api/calendar/timeline" ->
            """{"timezone":"$PRAGUE","today":"$DAY","now":{"date":"$DAY","time":"10:00"},""" +
                """"from":"$DAY","to":"$LATER","items":[]}"""
        else -> """{"items":[]}"""
    }

    private companion object {
        val SPACE_PREFIX = Regex("^/api/spaces/[^/]+(?=/)")
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class MergedCalendarsBatchTest {
    private fun TestScope.calendars(server: FiftyProjectsServer): Pair<CalendarRepository, CalendarAgendaRepository> {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val api = AuthenticatedApi(ApiClient(server.engine), storage) {}
        val spaces = HttpSpacesRepository(api)
        val content = SharedContent(api, spaces) { api.inSpace(it) }
        val tenants = mutableMapOf<String, SpaceCalendars>()
        val spaceOf = { space: String ->
            tenants.getOrPut(space) {
                val inSpace = api.inSpace(space)
                SpaceCalendars(
                    HttpCalendarRepository(inSpace, CalendarChanges()),
                    HttpCalendarAgendaRepository(inSpace),
                    HttpCalendarCatalogRepository(inSpace, CalendarChanges()),
                )
            }
        }
        val zones = SpaceZones(spaces::spaces) { personalSchema() }
        val personal = HttpCalendarRepository(api, CalendarChanges())
        return MergedCalendarRepository(
            personal, spaces, zones, spaceOf, content.catalog::projectTree, api, content.tenants,
        ) to MergedCalendarAgendaRepository(
            HttpCalendarAgendaRepository(api), spaces, zones, spaceOf, content.catalog::projectTree, api,
            content.tenants,
        )
    }

    private fun FiftyProjectsServer.forget() {
        batches = 0
        alone.clear()
    }

    @Test fun `fifty shared projects are read in three batches for a window and two for an agenda page`() = runTest {
        val server = FiftyProjectsServer(StandardTestDispatcher(testScheduler))
        val (calendar, agenda) = calendars(server)
        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER))
        server.forget()

        val window = assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER)).value
        assertEquals(emptyList(), window.unavailableSpaces)
        assertTrue(server.batches <= 3, "${server.batches} batches")
        server.forget()

        assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null))
        assertTrue(server.batches <= 2, "${server.batches} batches")
    }

    @Test fun `without a space the calendar asks as it does for one person and sends no batch`() = runTest {
        val server = FiftyProjectsServer(StandardTestDispatcher(testScheduler), shared = 0)
        val (calendar, agenda) = calendars(server)
        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER))
        server.forget()

        assertIs<RepositoryResult.Content<CalendarWindow>>(calendar.window(DAY, LATER))
        assertIs<RepositoryResult.Content<CalendarAgendaPage>>(agenda.page(DAY, null))

        assertEquals(0, server.batches)
        assertEquals(
            listOf(
                "/api/badge-counts", "/api/calendar/agenda", "/api/calendar/timeline",
                "/api/databases/calendars/query", "/api/spaces", "/api/spaces",
            ),
            server.alone.sorted(),
        )
    }
}
