package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.EventOrganizer
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val OCCURRENCE_ID = "s1@2026-10-16"

/** The attendance of an event's meeting in the Podrobnosti sheet: reading it, answering it, and reading it again. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsAttendanceTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val event = aTask(OCCURRENCE_ID).copy(kind = ItemKind.EVENT, schedule = Schedule(WORK_TODAY, "10:00", null))
    private val organizer = EventOrganizer("Daniel", "daniel@example.test", isSelf = false)

    private fun attendance(
        own: AttendanceStatus = AttendanceStatus.NEEDS_ACTION,
        canRespond: Boolean = true,
        recurring: Boolean = false,
    ) = EventAttendance(
        organizer = organizer,
        attendees = listOf(
            EventAttendee("Me", "me@example.test", own, isSelf = true),
            EventAttendee("Eva", null, AttendanceStatus.ACCEPTED, isSelf = false),
            EventAttendee(null, "petr@example.test", AttendanceStatus.TENTATIVE, isSelf = false),
            EventAttendee("Jana", "jana@example.test", AttendanceStatus.DECLINED, isSelf = false),
            EventAttendee("Odd", "odd@example.test", AttendanceStatus.UNKNOWN, isSelf = false),
        ),
        canRespond = canRespond,
        recurring = recurring,
    )

    private fun serving(value: EventAttendance) {
        fake.onAttendance = { RepositoryResult.Content(value) }
    }

    private fun sheet(kind: ItemKind = ItemKind.EVENT): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(if (kind == ItemKind.EVENT) event else aTask("t1")) }
        return fake.factory().itemDetailsViewModel(kind, if (kind == ItemKind.EVENT) OCCURRENCE_ID else "t1")
    }

    private fun ItemDetailsViewModel.ownStatus() = state.value.attendance?.attendees?.single { it.isSelf }?.status

    @Test fun `an event shows its organizer and every attendee with their status`() = runTest(dispatcher) {
        serving(attendance(own = AttendanceStatus.NEEDS_ACTION, recurring = true))
        val vm = sheet()
        runCurrent()

        val shown = vm.state.value.attendance
        assertEquals(listOf(OCCURRENCE_ID), fake.attendanceReads)
        assertEquals(AttendanceOrganizer("Daniel", "daniel@example.test", isSelf = false), shown?.organizer)
        assertEquals(
            listOf(
                AttendeeStatus.NEEDS_ACTION,
                AttendeeStatus.ACCEPTED,
                AttendeeStatus.TENTATIVE,
                AttendeeStatus.DECLINED,
                AttendeeStatus.UNKNOWN,
            ),
            shown?.attendees?.map { it.status },
        )
        assertEquals(
            AttendanceAttendee(null, "petr@example.test", AttendeeStatus.TENTATIVE, isSelf = false),
            shown?.attendees?.get(2),
        )
        assertTrue(shown?.canRespond == true)
        assertTrue(shown?.recurring == true)
        assertNull(shown?.answer, "No answer yet")
        assertNull(vm.state.value.sentAnswer)
        vm.close()
    }

    @Test fun `the bar marks the answer the provider holds`() = runTest(dispatcher) {
        listOf(
            AttendanceStatus.ACCEPTED to AttendanceReply.ACCEPT,
            AttendanceStatus.TENTATIVE to AttendanceReply.TENTATIVE,
            AttendanceStatus.DECLINED to AttendanceReply.DECLINE,
            AttendanceStatus.UNKNOWN to null,
        ).forEach { (own, reply) ->
            serving(attendance(own = own))
            val vm = sheet()
            runCurrent()
            assertEquals(reply, vm.state.value.attendance?.answer)
            vm.close()
        }
    }

    @Test fun `an event without attendees and a task show no attendance`() = runTest(dispatcher) {
        val empty = EventAttendance(null, emptyList(), canRespond = false, recurring = false)
        serving(empty)
        val vm = sheet()
        runCurrent()
        assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.attendance)
        vm.close()

        serving(attendance())
        val task = sheet(ItemKind.TASK)
        runCurrent()
        assertNull(task.state.value.attendance)
        assertEquals(listOf(OCCURRENCE_ID), fake.attendanceReads, "A task reads no attendance")
        task.close()
    }

    @Test fun `a failed attendance read keeps the sheet and what it showed`() = runTest(dispatcher) {
        fake.onAttendance = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = sheet()
        runCurrent()
        assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.attendance)
        assertNull(vm.state.value.notice)

        serving(attendance(own = AttendanceStatus.ACCEPTED))
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)

        fake.onAttendance = { error("boom") }
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
        assertNull(vm.state.value.notice)
        vm.close()
    }

    @Test fun `an answer to a single event shows at once and is sent for the whole meeting`() = runTest(dispatcher) {
        serving(attendance())
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = true))
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.sentAnswer)
        assertEquals(AttendeeStatus.ACCEPTED, vm.ownStatus())
        runCurrent()

        assertEquals(listOf(Triple(OCCURRENCE_ID, AttendanceAnswer.ACCEPT, false)), fake.responses)
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer, "Kept after the send")
        vm.close()
    }

    @Test fun `a recurring event is answered for this occurrence or for all as chosen`() = runTest(dispatcher) {
        serving(attendance(recurring = true))
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.TENTATIVE, onlyOccurrence = true))
        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.DECLINE, onlyOccurrence = false))
        runCurrent()

        assertEquals(
            listOf(
                Triple(OCCURRENCE_ID, AttendanceAnswer.TENTATIVE, true),
                Triple(OCCURRENCE_ID, AttendanceAnswer.DECLINE, false),
            ),
            fake.responses,
        )
        assertEquals(AttendanceReply.DECLINE, vm.state.value.attendance?.answer)
        vm.close()
    }

    @Test fun `the answer survives a read with the old one and a read with the new one keeps it`() =
        runTest(dispatcher) {
            serving(attendance(own = AttendanceStatus.DECLINED))
            val vm = sheet()
            runCurrent()
            vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
            runCurrent()

            fake.serverChanges.emit(Unit)
            runCurrent()
            assertEquals(2, fake.attendanceReads.size)
            assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
            assertEquals(AttendeeStatus.ACCEPTED, vm.ownStatus())
            assertEquals(AttendanceReply.ACCEPT, vm.state.value.sentAnswer)

            serving(attendance(own = AttendanceStatus.ACCEPTED))
            fake.serverChanges.emit(Unit)
            runCurrent()
            assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
            assertNull(vm.state.value.sentAnswer, "The read returned it")

            serving(attendance(own = AttendanceStatus.TENTATIVE))
            fake.serverChanges.emit(Unit)
            runCurrent()
            assertEquals(AttendanceReply.TENTATIVE, vm.state.value.attendance?.answer, "A later answer elsewhere shows")
            vm.close()
        }

    @Test fun `a change elsewhere brings the attendance even when an edit makes its item outdated`() =
        runTest(dispatcher) {
            serving(attendance(own = AttendanceStatus.DECLINED))
            val vm = sheet()
            runCurrent()
            val load = fake.onLoad
            val answer = CompletableDeferred<Unit>()
            fake.onLoad = { kind, id ->
                answer.await()
                load(kind, id)
            }
            serving(attendance(own = AttendanceStatus.ACCEPTED))
            fake.serverChanges.emit(Unit)
            runCurrent()
            vm.onAction(ItemDetailsAction.SetDescription("Mine"))
            runCurrent()
            answer.complete(Unit)
            runCurrent()

            assertEquals("Mine", vm.state.value.description)
            assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
            vm.close()
        }

    @Test fun `a refused answer shows the notice and the answer as read`() = runTest(dispatcher) {
        serving(attendance(own = AttendanceStatus.DECLINED))
        val vm = sheet()
        runCurrent()
        fake.onRespond = { _, _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
        assertEquals(AttendanceReply.ACCEPT, vm.state.value.attendance?.answer)
        runCurrent()

        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.notice)
        assertEquals(AttendanceReply.DECLINE, vm.state.value.attendance?.answer)
        assertEquals(AttendeeStatus.DECLINED, vm.ownStatus())
        assertNull(vm.state.value.sentAnswer)

        fake.onRespond = { _, _, _ -> error("boom") }
        vm.onAction(ItemDetailsAction.DismissNotice)
        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.TENTATIVE, onlyOccurrence = false))
        runCurrent()
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        assertEquals(AttendanceReply.DECLINE, vm.state.value.attendance?.answer)
        vm.close()
    }

    @Test fun `an answer on its way is saved until the server has answered`() = runTest(dispatcher) {
        serving(attendance())
        val vm = sheet()
        runCurrent()
        for (answer in listOf(RepositoryResult.Content(Unit), RepositoryResult.Failure(FailureKind.UNAVAILABLE))) {
            val gate = CompletableDeferred<Unit>()
            fake.onRespond = { _, _, _ ->
                gate.await()
                answer
            }
            vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
            assertTrue(vm.state.value.saving)
            vm.onAction(ItemDetailsAction.SetTitle("New"))
            runCurrent()
            assertTrue(vm.state.value.saving, "A change that is written leaves the answer on its way")
            gate.complete(Unit)
            runCurrent()
            assertFalse(vm.state.value.saving, "$answer")
        }
        vm.close()
    }

    @Test fun `a failed earlier answer keeps a later one that is still on its way`() = runTest(dispatcher) {
        serving(attendance())
        val vm = sheet()
        runCurrent()
        fake.onRespond = { _, answer, _ ->
            if (answer == AttendanceAnswer.ACCEPT) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            } else {
                RepositoryResult.Content(Unit)
            }
        }

        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
        vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.DECLINE, onlyOccurrence = false))
        runCurrent()

        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        assertEquals(AttendanceReply.DECLINE, vm.state.value.attendance?.answer)
        assertEquals(AttendanceReply.DECLINE, vm.state.value.sentAnswer)
        vm.close()
    }

    @Test fun `nothing is answered before the attendance is read or when the person cannot answer`() =
        runTest(dispatcher) {
            fake.onAttendance = { RepositoryResult.Failure(FailureKind.NOT_FOUND) }
            val vm = sheet()
            runCurrent()
            vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
            runCurrent()
            vm.close()

            serving(attendance(canRespond = false))
            val readOnly = sheet()
            runCurrent()
            assertFalse(readOnly.state.value.attendance?.canRespond ?: true)
            readOnly.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
            runCurrent()
            assertNull(readOnly.state.value.attendance?.answer)
            assertTrue(fake.responses.isEmpty())
            readOnly.close()
        }

    @Test fun `every load of the item reads the attendance again`() = runTest(dispatcher) {
        serving(attendance())
        val vm = sheet()
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(ItemDetailsAction.SetPlace("Elsewhere"))
        runCurrent()

        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        assertEquals(2, fake.attendanceReads.size)
        vm.close()
    }

    @Test fun `a server change before the item loaded or after closing reads nothing`() = runTest(dispatcher) {
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = fake.factory().itemDetailsViewModel(ItemKind.EVENT, OCCURRENCE_ID)
        runCurrent()
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertTrue(fake.attendanceReads.isEmpty())

        val open = sheet()
        runCurrent()
        open.close()
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(1, fake.attendanceReads.size)
        vm.close()
    }

    @Test fun `the sheet is saving until an answer or a change of the invitees is sent`() = runTest(dispatcher) {
        serving(attendance().copy(canInvite = true, canRemove = true))
        val vm = sheet()
        runCurrent()
        for (refusal in listOf(null, FailureKind.REJECTED)) {
            val gate = CompletableDeferred<Unit>()
            suspend fun sent(): RepositoryResult<Unit> {
                gate.await()
                return refusal?.let { RepositoryResult.Failure(it) } ?: RepositoryResult.Content(Unit)
            }
            fake.onRespond = { _, _, _ -> sent() }
            fake.onChangeInvitees = { sent() }
            vm.onAction(ItemDetailsAction.AnswerAttendance(AttendanceReply.ACCEPT, onlyOccurrence = false))
            vm.onAction(ItemDetailsAction.RemoveAttendee("petr@example.test", onlyOccurrence = false))
            runCurrent()
            assertTrue(vm.state.value.saving, "$refusal")
            gate.complete(Unit)
            runCurrent()
            assertFalse(vm.state.value.saving, "$refusal")
        }
        vm.close()
    }

    @Test fun `only another attendee with an address of an event that lets people go is removed`() {
        val me = AttendanceAttendee("Me", "me@example.test", AttendeeStatus.ACCEPTED, isSelf = true)
        val eva = AttendanceAttendee("Eva", "eva@example.test", AttendeeStatus.ACCEPTED, isSelf = false)
        val open = ItemAttendance(null, listOf(me, eva), canRespond = true, recurring = false, null, canRemove = true)
        assertEquals("eva@example.test", open.removableAddress(eva))
        assertNull(open.removableAddress(me))
        assertNull(open.removableAddress(eva.copy(address = null)))
        assertNull(open.copy(canRemove = false).removableAddress(eva))
    }
}
