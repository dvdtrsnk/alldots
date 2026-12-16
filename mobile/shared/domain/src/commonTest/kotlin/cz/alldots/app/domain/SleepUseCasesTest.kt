package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.WakeSettings
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SleepUseCasesTest {
    private val weekdays = samplePlan("a", setOf(1, 2, 3, 4, 5))
    private val weekend = samplePlan("b", setOf(6, 7), position = 1)
    private val night = CalendarDay(2026, 10, 16)

    private fun overview(vararg plans: SleepPlan) = SleepOverview(sampleSettings(), plans.toList(), null)

    @Test fun `loading orders the plans`() = runTest {
        val repository = RecordingSleepRepository(RepositoryResult.Content(overview(weekend, weekdays)))
        val result = LoadSleep(repository)(night)
        assertEquals(RepositoryResult.Content(overview(weekdays, weekend)), result)
        assertEquals(listOf("overview:2026-10-16"), repository.calls)
    }

    @Test fun `loading passes a failure on`() = runTest {
        val repository = RecordingSleepRepository(RepositoryResult.Failure(FailureKind.UNAUTHORIZED))
        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), LoadSleep(repository)(null))
    }

    @Test fun `repeated or blank plan ids are invalid data`() = runTest {
        val invalid = RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val repeated = RecordingSleepRepository(RepositoryResult.Content(overview(weekdays, weekdays)))
        assertEquals(invalid, LoadSleep(repeated)(null))
        val blank = RecordingSleepRepository(RepositoryResult.Content(overview(samplePlan(" ", setOf(1)))))
        assertEquals(invalid, LoadSleep(blank)(null))
    }

    @Test fun `settings accept only the offered goals and leads`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepSettings(repository)
        val rejected = RepositoryResult.Failure(FailureKind.REJECTED)
        assertEquals(rejected, edit(sampleSettings(), SleepSettingsChange(goalMinutes = 400)))
        assertEquals(rejected, edit(sampleSettings(), SleepSettingsChange(prepReminderMinutes = 20)))
        assertTrue(repository.calls.isEmpty())
        assertEquals(RepositoryResult.Content(Unit), edit(sampleSettings(), SleepSettingsChange(goalMinutes = 450)))
        assertEquals(
            RepositoryResult.Content(Unit),
            edit(sampleSettings(), SleepSettingsChange(alarmSound = SleepSound.PIANO)),
        )
        assertEquals(2, repository.calls.size)
    }

    private fun draft(
        days: Set<Int> = setOf(1, 2, 3),
        bed: Int = 23 * 60,
        wake: Int = 6 * 60 + 45,
        alarm: Boolean = true,
    ) = SleepScheduleDraft(days, SleepTimes(bed, wake), alarm)

    private val rejected = RepositoryResult.Failure(FailureKind.REJECTED)

    @Test fun `saving an existing plan updates it in one write`() = runTest {
        val repository = RecordingSleepRepository()
        val result = EditSleepPlans(repository).save(listOf(weekdays, weekend), "a", "unused", draft())
        assertEquals(RepositoryResult.Content(Unit), result)
        val change = SleepPlanChange(wakeDays = setOf(1, 2, 3), bed = time("23:00"), wake = time("06:45"), alarm = true)
        assertEquals(listOf("update:a:$change"), repository.calls)
    }

    @Test fun `saving a new plan creates it after the last plan under the given name`() = runTest {
        val repository = RecordingSleepRepository()
        val result = EditSleepPlans(repository).save(listOf(weekdays, weekend), null, "Other days", draft(setOf(6)))
        assertEquals(RepositoryResult.Content(Unit), result)
        val plan = NewSleepPlan("Other days", setOf(6), time("23:00"), time("06:45"), alarm = true, position = 2)
        assertEquals(listOf("create:$plan"), repository.calls)
    }

    @Test fun `saving a plan refuses what cannot be written and writes nothing`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepPlans(repository)
        val plans = listOf(weekdays, weekend)
        listOf(
            "no day" to draft(days = emptySet()),
            "a day that is no weekday" to draft(days = setOf(8)),
            "a day of week zero" to draft(days = setOf(0, 1)),
            "the end of the day as a time" to draft(bed = 24 * 60, wake = 6 * 60),
            "minutes past the day" to draft(wake = 25 * 60),
            "negative minutes" to draft(bed = -5),
            "a night shorter than an hour" to draft(bed = 23 * 60, wake = 23 * 60 + 30),
            "a night longer than twelve hours" to draft(bed = 20 * 60, wake = 10 * 60),
        ).forEach { (name, draft) ->
            assertEquals(rejected, edit.save(plans, "a", "Name", draft), name)
            assertEquals(rejected, edit.save(plans, null, "Name", draft), name)
        }
        assertEquals(rejected, edit.save(plans, null, " ", draft()), "a new plan without a name")
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `saving a plan no plan has is not found`() = runTest {
        val repository = RecordingSleepRepository()
        val result = EditSleepPlans(repository).save(listOf(weekdays), "zz", "Name", draft())
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), result)
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `a refused write is the answer of saving`() = runTest {
        val repository = RecordingSleepRepository(writeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        val edit = EditSleepPlans(repository)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), edit.save(listOf(weekdays), "a", "N", draft()))
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), edit.save(listOf(weekdays), null, "N", draft()))
    }

    @Test fun `only a plan that is not the last one is deleted`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepPlans(repository)
        assertEquals(rejected, edit.delete(listOf(weekdays), "a"))
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), edit.delete(listOf(weekdays, weekend), "zz"))
        assertEquals(RepositoryResult.Content(Unit), edit.delete(listOf(weekdays, weekend), "b"))
        assertEquals(listOf("delete:b"), repository.calls)
    }

    @Test fun `a night change needs something to change and valid times`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepNight(repository)
        assertEquals(rejected, edit(night, SleepNightChange()))
        assertEquals(rejected, edit(night, SleepNightChange(wake = time("24:00"))))
        assertEquals(rejected, edit(night, SleepNightChange(bed = time("23:00"), wake = time("23:30"))))
        assertEquals(rejected, edit(night, SleepNightChange(bed = time("18:00"), wake = time("11:00"))))
        assertTrue(repository.calls.isEmpty())
        edit(night, SleepNightChange(bed = time("22:00")))
        edit(night, SleepNightChange(alarm = false))
        edit(night, SleepNightChange(reset = true))
        edit(night, SleepNightChange(bed = time("23:00"), wake = time("07:00")))
        assertEquals(4, repository.calls.size)
    }

    @Test fun `a night change with both times needs a night of an allowed length`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepNight(repository)
        assertEquals(rejected, edit(night, SleepNightChange(bed = time("23:00"), wake = time("23:30"))))
        assertEquals(rejected, edit(night, SleepNightChange(bed = time("20:00"), wake = time("10:00"))))
        assertTrue(repository.calls.isEmpty())
        assertEquals(
            RepositoryResult.Content(null),
            edit(night, SleepNightChange(bed = time("23:00"), wake = time("07:00"))),
        )
        assertEquals(1, repository.calls.size)
    }

    @Test fun `committing a night writes both times and the alarm`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepNight(repository)
        edit.commit(night, SleepTimes(22 * 60, 6 * 60), alarm = false)
        val change = SleepNightChange(bed = time("22:00"), wake = time("06:00"), alarm = false)
        assertEquals(listOf("night:$night:$change"), repository.calls)
    }

    @Test fun `committing a night refuses minutes that are no start time and a bad length`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepNight(repository)
        assertEquals(rejected, edit.commit(night, SleepTimes(-1, 6 * 60), alarm = true))
        assertEquals(rejected, edit.commit(night, SleepTimes(23 * 60, 24 * 60), alarm = true))
        assertEquals(rejected, edit.commit(night, SleepTimes(23 * 60, 1500), alarm = true))
        assertEquals(rejected, edit.commit(night, SleepTimes(23 * 60, 23 * 60 + 30), alarm = true))
        assertTrue(repository.calls.isEmpty())
    }

    private val windDown =
        SleepShortcutTrigger("t1", SleepTriggerAnchor.ALARM, -15, "wind-down", SleepTriggerKind.CUSTOM)

    @Test fun `settings accept only wake codes and shortcut triggers that can be stored`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepSettings(repository)
        val refused = listOf(
            SleepSettingsChange(wakeCodes = listOf("a", "a")),
            SleepSettingsChange(wakeCodes = listOf(" ")),
            SleepSettingsChange(wakeCodes = List(WakeCodes.MAX_CODES + 1) { "code$it" }),
            SleepSettingsChange(wakeCodes = listOf("x".repeat(WakeCodes.MAX_CODE_LENGTH + 1))),
            SleepSettingsChange(shortcutTriggers = listOf(windDown, windDown)),
            SleepSettingsChange(shortcutTriggers = listOf(windDown.copy(code = " "))),
            SleepSettingsChange(shortcutTriggers = listOf(windDown.copy(offsetMinutes = 481))),
            SleepSettingsChange(shortcutTriggers = listOf(windDown.copy(offsetMinutes = -481))),
            SleepSettingsChange(
                shortcutTriggers = List(SleepTriggerRules.MAX_TRIGGERS + 1) { windDown.copy(id = "t$it") },
            ),
        )
        for (change in refused) assertEquals(rejected, edit(sampleSettings(), change), "$change")
        assertTrue(repository.calls.isEmpty())

        val accepted = listOf(
            SleepSettingsChange(wakeCodes = listOf("123", "456"), wakeRequiresCode = true),
            SleepSettingsChange(shortcutTriggers = listOf(windDown, windDown.copy(id = "t2", offsetMinutes = 480))),
            SleepSettingsChange(turnsOffSleepFocus = true),
        )
        for (change in accepted) assertEquals(RepositoryResult.Content(Unit), edit(sampleSettings(), change), "$change")
        assertEquals(accepted.size, repository.calls.size)
    }

    @Test fun `the wake settings are written as the differences from the server's`() = runTest {
        val held = sampleSettings().copy(wakeRequiresCode = true, wakeCodes = listOf("123"))
        val repository = RecordingSleepRepository(RepositoryResult.Content(SleepOverview(held, emptyList(), null)))
        val edit = EditWakeSettings(repository, EditSleepSettings(repository))

        assertEquals(RepositoryResult.Content(Unit), edit(WakeSettings(true, listOf("123"))))
        assertEquals(listOf("overview:null"), repository.calls, "settings the server holds are not written again")

        assertEquals(RepositoryResult.Content(Unit), edit(WakeSettings(false, listOf(" 123 ", "456", "456"))))
        val change = SleepSettingsChange(wakeRequiresCode = false, wakeCodes = listOf("123", "456"))
        assertEquals(listOf("overview:null", "overview:null", "settings:settings:$change"), repository.calls)
    }

    @Test fun `the wake settings are not written when the server cannot be read or they cannot be stored`() = runTest {
        val unreadable = RecordingSleepRepository(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            EditWakeSettings(unreadable, EditSleepSettings(unreadable))(WakeSettings(true, listOf("1"))),
        )

        val repository = RecordingSleepRepository(RepositoryResult.Content(overview(weekdays)))
        val tooMany = WakeSettings(true, List(WakeCodes.MAX_CODES + 1) { "code$it" })
        assertEquals(rejected, EditWakeSettings(repository, EditSleepSettings(repository))(tooMany))
        assertEquals(listOf("overview:null"), repository.calls)
    }

    @Test fun `a night change can turn shortcut triggers off and only valid lists are written`() = runTest {
        val repository = RecordingSleepRepository()
        val edit = EditSleepNight(repository)

        assertEquals(rejected, edit(night, SleepNightChange(skippedTriggerIds = listOf("t1", "t1"))))
        assertEquals(rejected, edit(night, SleepNightChange(skippedTriggerIds = listOf(" "))))
        assertEquals(rejected, edit(night, SleepNightChange(skippedTriggerIds = List(33) { "t$it" })))
        assertTrue(repository.calls.isEmpty())

        edit(night, SleepNightChange(skippedTriggerIds = listOf("t1")))
        edit(night, SleepNightChange(skippedTriggerIds = emptyList()))
        val one = SleepNightChange(skippedTriggerIds = listOf("t1"))
        val none = SleepNightChange(skippedTriggerIds = emptyList())
        assertEquals(listOf("night:$night:$one", "night:$night:$none"), repository.calls)
    }

    @Test fun `a settings change replaces only the fields it names`() {
        val change = SleepSettingsChange(goalMinutes = 450, alarmSound = SleepSound.BIRDS)
        val applied = change.applyTo(sampleSettings())
        assertEquals(450, applied.goalMinutes)
        assertEquals(SleepSound.BIRDS, applied.alarmSound)
        assertEquals(sampleSettings().copy(goalMinutes = 450, alarmSound = SleepSound.BIRDS), applied)
    }

    @Test fun `a settings change carries the wake settings the focus switch and the triggers`() {
        val change = SleepSettingsChange(
            wakeRequiresCode = true,
            wakeCodes = listOf("1"),
            turnsOffSleepFocus = true,
            shortcutTriggers = listOf(windDown),
        )
        val applied = change.applyTo(sampleSettings())

        assertEquals(true, applied.wakeRequiresCode)
        assertEquals(listOf("1"), applied.wakeCodes)
        assertEquals(true, applied.turnsOffSleepFocus)
        assertEquals(listOf(windDown), applied.shortcutTriggers)
        assertEquals(change, applied.differencesFrom(sampleSettings()))
        assertEquals(SleepSettingsChange(), applied.differencesFrom(applied))
    }
}
