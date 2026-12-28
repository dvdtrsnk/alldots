package cz.alldots.app.domain

import cz.alldots.app.core.AccountNotificationSwitch
import cz.alldots.app.core.AccountProblemsLevel
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private val NOW = Instant.parse("2026-10-16T00:00:00Z")
private val TODAY = CalendarDay(2026, 10, 16)
private val FAMILY = Space("s1", SpaceRole.EDITOR, "Europe/Prague", "en", SpaceProject("p-s1", "Family"))
private val CLUB = Space("s2", SpaceRole.VIEWER, "UTC", "en", SpaceProject("p-s2", "Club"))

private val PREFS = AccountNotificationPrefs(
    approvals = true,
    invites = true,
    reminders = true,
    calendarChanges = true,
    problemsLevel = AccountProblemsLevel.CRITICAL,
    problemsSummary = true,
    badgeApprovals = true,
    badgeInvites = true,
    badgeInbox = true,
)

private object StoredPrefs : AccountNotificationRepository {
    override suspend fun load() = RepositoryResult.Content(PREFS)

    override suspend fun setSwitch(switch: AccountNotificationSwitch, on: Boolean) = error("not used")

    override suspend fun setProblemsLevel(level: AccountProblemsLevel) = error("not used")
}

private fun spaceEvent(id: String, calendarId: String, at: String = "10:00") =
    entry(id = id, calendarId = calendarId, schedule = CalendarSchedule(TODAY, null, time(at), null))
        .copy(alertMinutes = 30)

private fun spaceTask(id: String, at: String = "14:00") = entry(
    id = id,
    kind = CalendarEntryKind.TASK,
    calendarId = "tasks-$id",
    schedule = CalendarSchedule(TODAY, null, time(at), null),
    status = CalendarEntry.STATUS_OPEN,
).copy(notifications = true, alarm = true)

private fun window(vararg entries: CalendarEntry, zone: String = "Europe/Prague", muted: Set<String> = emptySet()) =
    CalendarWindow(
        CalendarTimeline(zone, TODAY, 0, TODAY, TODAY, entries.toList()),
        entries.mapNotNull { it.calendarId }.distinct().map { calendar(it).copy(notify = it !in muted) },
        0,
    )

private fun load(
    personal: CalendarWindow,
    vararg spaces: Pair<Space, RepositoryResult<CalendarWindow>?>,
    listing: RepositoryResult<Unit> = RepositoryResult.Content(Unit),
): LoadDeviceReminders {
    val off = sampleSettings().copy(enabled = false)
    val sleep = RecordingSleepRepository(
        overviewResult = RepositoryResult.Content(SleepOverview(off, emptyList(), null)),
    )
    return LoadDeviceReminders(
        RecordingCalendarRepository(personal),
        sleep,
        StoredPrefs,
        SpaceReminderCalendars {
            listing.then {
                RepositoryResult.Content(
                    spaces.map { (space, answer) ->
                        val windows = (answer as? RepositoryResult.Content)?.value
                        SpaceReminderCalendar(space, RecordingCalendarRepository(windows))
                    },
                )
            }
        },
    )
}

private suspend fun LoadDeviceReminders.planned(): List<UpcomingReminder> =
    assertIs<RepositoryResult.Content<List<UpcomingReminder>>>(invoke(NOW, TODAY)).value

class SpaceRemindersTest {
    @Test
    fun theTimelineOfASpaceIsPlannedLikeThePersonalOneAndItsRemindersNameTheSpace() = runTest {
        val loaded = load(
            window(spaceEvent("p-event", "own")),
            FAMILY to RepositoryResult.Content(window(spaceEvent("s-event", "shared"), spaceTask("s-task"))),
        )

        val reminders = loaded.planned()

        // 10:00 in Prague is 08:00Z, 30 minutes before it 07:30Z; the task rings at 14:00 (12:00Z) as an alarm.
        assertEquals(
            listOf(
                Triple("p-event", null, "2026-10-16T07:30:00Z"),
                Triple("s-event", "s1", "2026-10-16T07:30:00Z"),
                Triple("s-task", "s1", "2026-10-16T12:00:00Z"),
            ),
            reminders.map { Triple(it.itemId, it.spaceId, "${it.fireAt}") },
        )
        assertEquals(listOf(false, false, true), reminders.map { it.alarm })
    }

    @Test
    fun aSpaceIsReadInItsOwnZone() = runTest {
        val loaded = load(
            window(),
            CLUB to RepositoryResult.Content(window(spaceEvent("c-event", "shared"), zone = "UTC")),
        )

        assertEquals(listOf("2026-10-16T09:30:00Z"), loaded.planned().map { "${it.fireAt}" })
    }

    @Test
    fun aCalendarOfASpaceTheMemberMutedRingsNothingWhileTheOthersStillRing() = runTest {
        val loaded = load(
            window(spaceEvent("p-event", "own")),
            FAMILY to RepositoryResult.Content(
                window(spaceEvent("quiet", "muted"), spaceEvent("loud", "shared"), muted = setOf("muted")),
            ),
        )

        // Both remind at the same moment, so they are ordered by key.
        assertEquals(listOf("loud", "p-event"), loaded.planned().map { it.itemId })
    }

    @Test
    fun theRemindersOfASpaceThatIsNoLongerListedAreGoneFromThePlan() = runTest {
        val withSpace = load(
            window(spaceEvent("p-event", "own")),
            FAMILY to RepositoryResult.Content(window(spaceEvent("s-event", "shared"))),
        )
        val afterLoss = load(window(spaceEvent("p-event", "own")))

        assertEquals(listOf("p-event", "s-event"), withSpace.planned().map { it.itemId })
        assertEquals(listOf("p-event"), afterLoss.planned().map { it.itemId })
    }

    @Test
    fun aSpaceThatCannotBeReadOrListedFailsThePlanSoTheDeviceKeepsItsReminders() = runTest {
        val unavailable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val cases = listOf(
            load(window(), FAMILY to null),
            load(window(), listing = unavailable),
        )

        for (case in cases) assertEquals(unavailable, case(NOW, TODAY))
    }

    @Test
    fun anItemTheKeptPersonalAnswerStillHoldsIsPlannedAsTheSpaceHasIt() = runTest {
        val loaded = load(
            window(spaceEvent("moved", "own")),
            FAMILY to RepositoryResult.Content(window(spaceEvent("moved", "shared", at = "12:00"))),
        )

        val planned = loaded.planned()

        assertEquals(listOf("s1" to "2026-10-16T09:30:00Z"), planned.map { it.spaceId to "${it.fireAt}" })
    }

    @Test
    fun aTaskThatIsShownWithoutItsNotificationsPlansNothing() = runTest {
        val silent = spaceTask("somebody-elses").copy(notifications = false, alarm = false)
        val loaded = load(window(), FAMILY to RepositoryResult.Content(window(silent)))

        assertEquals(emptyList(), loaded.planned())
    }

    @Test
    fun theWindowsOfAllTenantsAreReadSideBySideAndTogetherOnlyBesideASpace() = runTest {
        for (spaces in listOf(listOf(FAMILY, CLUB), emptyList())) {
            // The windows of October and November of every tenant.
            val expected = (spaces.size + 1) * 2
            var asked = 0
            val all = CompletableDeferred<Unit>()
            fun gated(): CalendarRepository = object : CalendarRepository by RecordingCalendarRepository(window()) {
                override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
                    asked += 1
                    if (asked == expected) all.complete(Unit)
                    all.await()
                    return RepositoryResult.Content(window())
                }
            }
            var together = 0
            val calendars = object : SpaceReminderCalendars {
                override suspend fun active() =
                    RepositoryResult.Content(spaces.map { SpaceReminderCalendar(it, gated()) })

                override suspend fun <T> together(reads: suspend () -> T): T {
                    together += 1
                    return reads()
                }
            }
            val sleep = RecordingSleepRepository(
                overviewResult = RepositoryResult.Content(
                    SleepOverview(sampleSettings().copy(enabled = false), emptyList(), null),
                ),
            )

            val plan = LoadDeviceReminders(gated(), sleep, StoredPrefs, calendars)(NOW, TODAY)

            assertIs<RepositoryResult.Content<List<UpcomingReminder>>>(plan)
            assertEquals(expected, asked)
            assertEquals(if (spaces.isEmpty()) 0 else 1, together)
        }
    }
}

private fun searchResult(title: String) = SearchResult("i-$title", null, "tasks", title, emptyList(), null, null, null)

private class ScriptedSearch(var answer: RepositoryResult<List<SearchGroup>>) : SearchRepository {
    val queries = mutableListOf<String>()

    override suspend fun search(
        query: String,
        scope: SearchGroupType?,
        perGroupLimit: Int,
    ): RepositoryResult<List<SearchGroup>> {
        queries += query
        return answer
    }
}

private fun groups(type: SearchGroupType, vararg titles: String, total: Int = titles.size) =
    RepositoryResult.Content(listOf(SearchGroup(type, total, titles.map(::searchResult))))

class SearchEverywhereTest {
    private val task = SearchGroupType.TASK
    private val event = SearchGroupType.EVENT

    private fun everywhere(personal: ScriptedSearch, vararg spaces: Pair<Space, ScriptedSearch>) = SearchEverywhere(
        SearchEverything(personal),
        SpaceSearches { spaces.map { (space, search) -> SpaceSearch(space, SearchEverything(search)) } },
    )

    @Test
    fun theQueryGoesToThePersonalTenantAndEachSpaceAndTheGroupsAreMerged() = runTest {
        val personal = ScriptedSearch(groups(task, "own task", total = 6))
        val family = ScriptedSearch(groups(task, "family task"))
        val club = ScriptedSearch(groups(event, "club event"))

        val answer = assertIs<RepositoryResult.Content<SearchAnswer>>(
            everywhere(personal, FAMILY to family, CLUB to club)("plan", null),
        ).value

        val repositories = listOf(personal, family, club)
        assertEquals(listOf(listOf("plan"), listOf("plan"), listOf("plan")), repositories.map { it.queries })
        assertEquals(listOf(task, event), answer.groups.map { it.type })
        val tasks = answer.groups.first()
        assertEquals(7, tasks.total)
        assertEquals(
            listOf<Pair<String, Tenant>>(
                "own task" to Tenant.Personal,
                "family task" to Tenant.Space("s1"),
            ),
            tasks.results.map { it.title to it.tenant },
        )
        assertEquals(listOf(null, "Family"), tasks.results.map { it.spaceName })
        assertEquals(
            listOf("club event" to Tenant.Space("s2")),
            answer.groups.last().results.map { it.title to it.tenant },
        )
        assertEquals(emptyList(), answer.unavailableSpaces)
    }

    @Test
    fun aSpaceThatFailsIsLeftOutWithItsNameWhileTheOthersAreListed() = runTest {
        val answer = assertIs<RepositoryResult.Content<SearchAnswer>>(
            everywhere(
                ScriptedSearch(groups(task, "own task")),
                FAMILY to ScriptedSearch(RepositoryResult.Failure(FailureKind.UNAVAILABLE)),
                CLUB to ScriptedSearch(groups(task, "club task")),
            )("plan", null),
        ).value

        assertEquals(listOf("own task", "club task"), answer.groups.single().results.map { it.title })
        assertEquals(listOf(FAMILY), answer.unavailableSpaces)
    }

    @Test
    fun aFailedPersonalSearchFailsTheAnswerAndASpaceThatIsNoLongerListedLeavesTheResults() = runTest {
        val family = ScriptedSearch(groups(task, "family task"))
        val failing = everywhere(ScriptedSearch(RepositoryResult.Failure(FailureKind.UNAVAILABLE)), FAMILY to family)
        val lost = everywhere(ScriptedSearch(groups(task, "own task")))

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), failing("plan", null))
        val titles = assertIs<RepositoryResult.Content<SearchAnswer>>(lost("plan", null)).value.groups.single()
        assertEquals(listOf("own task"), titles.results.map { it.title })
    }
}
