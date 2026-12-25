package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.EventTaskEntry
import cz.alldots.app.domain.EventTaskState
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val OPEN = "notDone"
private const val DONE = "done"
private const val WONT_DO = "wontDo"
private const val MISSED = "missed"
private val IN_SPACE = Tenant.Space("space-family")

/** One row of the table of a tick or a skip made after another member set [theirs]. */
private data class Meanwhile(
    val inEvent: Boolean,
    val saw: String,
    val skip: Boolean,
    val theirs: String,
    /** The write of the personal tenant, which turns round what it reads. */
    val turned: Pair<String, String?>,
    /** The write of a space, `null` for none. */
    val written: Pair<String, String?>?,
)

private val DONE_IT = "done t true" to null
private val OPENED = "done t false" to null
private val SKIPPED = "skip t" to null
private val COMPLETED_THERE = "complete t in meeting" to null
private val SKIPPED_THERE = "skip t in meeting" to null

private val MEANWHILE = listOf(
    Meanwhile(false, OPEN, false, DONE, OPENED, null),
    Meanwhile(false, OPEN, false, WONT_DO, OPENED, "done t true" to OPEN),
    Meanwhile(false, DONE, false, OPEN, DONE_IT, null),
    Meanwhile(false, DONE, false, WONT_DO, OPENED, "done t false" to DONE),
    Meanwhile(false, OPEN, true, DONE, SKIPPED, "skip t" to OPEN),
    Meanwhile(false, OPEN, true, WONT_DO, SKIPPED, null),
    Meanwhile(true, OPEN, false, DONE, OPENED, null),
    Meanwhile(true, OPEN, false, WONT_DO, OPENED, "complete t in meeting" to OPEN),
    Meanwhile(true, DONE, false, OPEN, COMPLETED_THERE, null),
    Meanwhile(true, OPEN, true, DONE, SKIPPED_THERE, "skip t in meeting" to OPEN),
)

/**
 * A tick or a skip of a task in the calendar against what another member set meanwhile: a space writes the status its
 * person wanted at the tap, the personal tenant turns round what it finds.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarSpaceTicksTest : MainDispatcherTest() {
    private var repository = FakeCalendarRepository()

    /** The statuses the server holds, over which the writes of the calendar are laid when [reflects]. */
    private val server = mutableMapOf("t" to OPEN, "other" to OPEN)
    private var reflects = true
    private var applied = 0
    private var inEvent = false
    private var listed = true
    private var tenant: Tenant = IN_SPACE
    private var viewer = false
    private var lockedEvent = false
    private var elsewhere = false
    private var read: CompletableDeferred<Unit>? = null

    private fun task(id: String) = entry(
        id,
        CalendarEntryKind.TASK,
        schedule("12:00", null),
        status = server[id],
        tenant = tenant,
        memberReadOnly = viewer,
    )

    private fun row(id: String): EventTaskEntry {
        val status = server[id]
        val state = if (status == OPEN || status == MISSED) EventTaskState.OPEN else EventTaskState.DONE
        val shown = if (elsewhere && state == EventTaskState.DONE) EventTaskState.DONE_ELSEWHERE else state
        return EventTaskEntry(id, id, shown, null, skipped = status == WONT_DO)
    }

    private fun entries(): List<CalendarEntry> {
        if (reflects) applyWrites()
        val meeting = entry("meeting", schedule = schedule("10:00", "11:00"), tenant = tenant, readOnly = lockedEvent)
            .copy(tasks = if (inEvent && listed) listOf(row("t")) else emptyList())
        val own = if (inEvent && listed) listOf(task("other")) else listOf(task("t"), task("other"))
        return listOf(meeting) + own
    }

    private fun applyWrites() {
        repository.statusWrites.drop(applied).forEach { (call, _) ->
            val (verb, id) = call.split(" ")
            server[id] = when {
                verb == "skip" -> WONT_DO
                call.endsWith("false") -> OPEN
                else -> DONE
            }
        }
        applied = repository.statusWrites.size
    }

    private fun TestScope.loaded(): CalendarViewModel {
        repository.onWindow = { _, _ ->
            read?.await()
            RepositoryResult.Content(window(entries()))
        }
        return CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
        ).calendarViewModel("2026-10-16").also { runCurrent() }
    }

    private fun TestScope.tick(vm: CalendarViewModel, id: String = "t") =
        act(vm, CalendarAction.Gesture.ToggleDone(id, inEventId = "meeting".takeIf { inEvent && id == "t" }))

    private fun TestScope.skip(vm: CalendarViewModel) =
        act(vm, CalendarAction.Gesture.SkipTask("t", inEventId = "meeting".takeIf { inEvent }))

    /** Answers the tick of the other task and holds the read behind it, so what follows waits for its turn. */
    private fun TestScope.holdBehindAnotherTick(vm: CalendarViewModel) {
        read = CompletableDeferred()
        tick(vm, "other")
    }

    private fun TestScope.letTheReadGo() {
        read?.complete(Unit)
        read = null
        runCurrent()
    }

    private fun writesOfTheTask() = repository.statusWrites.filter { it.first.split(" ")[1] == "t" }

    private fun TestScope.written(case: Meanwhile, of: Tenant): List<Pair<String, String?>> {
        repository = FakeCalendarRepository()
        server["t"] = case.saw
        server["other"] = OPEN
        applied = 0
        inEvent = case.inEvent
        tenant = of
        val vm = loaded()
        holdBehindAnotherTick(vm)
        if (case.skip) skip(vm) else tick(vm)
        applyWrites()
        server["t"] = case.theirs
        letTheReadGo()
        return writesOfTheTask().also { vm.close() }
    }

    @Test fun `a tick or a skip of a space writes what its person wanted at the tap`() = runTest(dispatcher) {
        assertEquals(MEANWHILE.map { listOfNotNull(it.written) }, MEANWHILE.map { written(it, IN_SPACE) })
    }

    @Test fun `a tick or a skip of the personal tenant turns round what it finds`() = runTest(dispatcher) {
        assertEquals(MEANWHILE.map { listOf(it.turned) }, MEANWHILE.map { written(it, Tenant.Personal) })
    }

    @Test fun `a quick pair and two slow ticks of one task are written in turn`() = runTest(dispatcher) {
        val cases = mapOf(
            false to listOf(DONE_IT, SKIPPED),
            true to listOf(DONE_IT, OPENED),
        )
        cases.forEach { (twice, expected) ->
            repository = FakeCalendarRepository()
            applied = 0
            server["t"] = OPEN
            val vm = loaded()
            holdBehindAnotherTick(vm)
            tick(vm)
            if (twice) tick(vm) else skip(vm)
            letTheReadGo()
            assertEquals(expected, writesOfTheTask(), "two ticks: $twice")
            vm.close()
        }
    }

    @Test fun `a skip behind a waiting tick that wrote nothing is made over the status shown at the skip`() =
        runTest(dispatcher) {
            val vm = loaded()
            val write = CompletableDeferred<Unit>()
            repository.writeGate = write
            tick(vm, "other")
            tick(vm)
            server["t"] = DONE
            repository.changes.changed()
            runCurrent()
            skip(vm)
            repository.writeGate = null
            write.complete(Unit)
            runCurrent()
            assertEquals(listOf("skip t" to null), writesOfTheTask())
            vm.close()
        }

    @Test fun `a row done elsewhere cannot be ticked and can still be given up`() = runTest(dispatcher) {
        inEvent = true
        elsewhere = true
        server["t"] = DONE
        val vm = loaded()
        tick(vm)
        assertEquals(emptyList(), writesOfTheTask())
        skip(vm)
        assertEquals(listOf("skip t in meeting" to DONE), writesOfTheTask())
        vm.close()
    }

    @Test fun `a task done elsewhere by the turn of a tick that would open it is left alone`() = runTest(dispatcher) {
        inEvent = true
        server["t"] = DONE
        val vm = loaded()
        holdBehindAnotherTick(vm)
        tick(vm)
        elsewhere = true
        letTheReadGo()
        assertEquals(emptyList(), writesOfTheTask())
        vm.close()
    }

    @Test fun `a task is ticked done in an event nobody can edit`() = runTest(dispatcher) {
        inEvent = true
        lockedEvent = true
        val vm = loaded()
        tick(vm)
        assertEquals(listOf("complete t in meeting" to OPEN), writesOfTheTask())
        vm.close()
    }

    @Test fun `a task that became missed meanwhile is done without naming what was seen`() = runTest(dispatcher) {
        assertEquals(listOf(DONE_IT), written(Meanwhile(false, OPEN, false, MISSED, DONE_IT, DONE_IT), IN_SPACE))
    }

    @Test fun `a viewer of a space writes nothing`() = runTest(dispatcher) {
        viewer = true
        val vm = loaded()
        tick(vm)
        skip(vm)
        assertEquals(emptyList(), repository.statusWrites)
        vm.close()
    }

    @Test fun `a refused write repeated on a fresh reading writes the state wanted at the tap`() =
        runTest(dispatcher) {
            reflects = false
            val vm = loaded()
            repository.writeResults.add(RepositoryResult.Failure(FailureKind.REJECTED))
            holdBehindAnotherTick(vm)
            letTheReadGo()
            repository.statusWrites.clear()
            repository.writeResults.add(RepositoryResult.Failure(FailureKind.REJECTED))
            read = CompletableDeferred()
            tick(vm)
            server["t"] = WONT_DO
            letTheReadGo()
            assertEquals(listOf(DONE_IT, "done t true" to OPEN), writesOfTheTask())
            vm.close()
        }

    @Test fun `a skip behind an own tick that failed is made over the status shown`() = runTest(dispatcher) {
        inEvent = true
        val vm = loaded()
        holdBehindAnotherTick(vm)
        repository.writeResults.add(unavailable)
        tick(vm)
        skip(vm)
        letTheReadGo()
        assertEquals(
            listOf("complete t in meeting" to OPEN, "skip t in meeting" to OPEN),
            writesOfTheTask(),
        )
        vm.close()
    }

    @Test fun `a tick made after the window was shown again starts from what it shows`() = runTest(dispatcher) {
        val vm = loaded()
        tick(vm)
        server["t"] = OPEN
        applied = repository.statusWrites.size
        repository.changes.changed()
        runCurrent()
        tick(vm)
        assertEquals(listOf(DONE_IT, DONE_IT), writesOfTheTask())
        vm.close()
    }

    @Test fun `a refused command of a space is made once and the problem is shown`() = runTest(dispatcher) {
        inEvent = true
        val vm = loaded()
        repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
        tick(vm)
        assertEquals(listOf("complete t in meeting" to OPEN), writesOfTheTask())
        assertTrue(vm.state.value.problem)
        vm.close()
    }

    @Test fun `two ticks of one task in an event whose first write waits in the queue send done and then open`() =
        runTest(dispatcher) {
            // The row of an event does not show a write that waits to be sent.
            reflects = false
            inEvent = true
            val vm = loaded()
            holdBehindAnotherTick(vm)
            tick(vm)
            tick(vm)
            letTheReadGo()
            assertEquals(
                listOf("complete t in meeting" to OPEN, "done t false" to DONE),
                writesOfTheTask(),
            )
            vm.close()
        }

    @Test fun `a task another member opened again after the own tick is ticked done while another write waits`() =
        runTest(dispatcher) {
            val vm = loaded()
            tick(vm)
            val write = CompletableDeferred<Unit>()
            repository.writeGate = write
            tick(vm, "other")
            applied = repository.statusWrites.size
            server["t"] = OPEN
            repository.changes.changed()
            runCurrent()
            tick(vm)
            repository.writeGate = null
            write.complete(Unit)
            runCurrent()
            assertEquals(listOf(DONE_IT, DONE_IT), writesOfTheTask())
            vm.close()
        }

    @Test fun `a skip in an event that no longer lists the task is written on the task`() = runTest(dispatcher) {
        inEvent = true
        val vm = loaded()
        holdBehindAnotherTick(vm)
        skip(vm)
        listed = false
        letTheReadGo()
        assertEquals(listOf(SKIPPED), writesOfTheTask())
        vm.close()
    }
}
