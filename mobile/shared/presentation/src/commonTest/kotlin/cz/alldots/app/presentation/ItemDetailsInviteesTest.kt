package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.EventOrganizer
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val EVENT_ID = "s1@2026-10-16"
private val EVA = Invitee("eva@example.test", "Eva", "p-eva")

/** Inviting people to an event's meeting and removing them from the Podrobnosti sheet. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsInviteesTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val event = aTask(EVENT_ID).copy(kind = ItemKind.EVENT, schedule = Schedule(WORK_TODAY, "10:00", null))
    private val petr = EventAttendee("Petr", "petr@example.test", AttendanceStatus.ACCEPTED, isSelf = false, "p-petr")

    private fun synced(
        attendees: List<EventAttendee> = listOf(petr),
        canInvite: Boolean = true,
        canRemove: Boolean = true,
        recurring: Boolean = false,
    ) = EventAttendance(
        organizer = EventOrganizer("Me", "me@example.test", isSelf = true),
        attendees = attendees,
        canRespond = false,
        recurring = recurring,
        canInvite = canInvite,
        canRemove = canRemove,
    )

    private fun serving(value: EventAttendance) {
        fake.onAttendance = { RepositoryResult.Content(value) }
    }

    private fun sheet(): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(event) }
        return fake.factory().itemDetailsViewModel(ItemKind.EVENT, EVENT_ID)
    }

    private fun ItemDetailsViewModel.addresses() = state.value.attendance?.attendees?.map { it.address }

    @Test fun `the rights and each attendee's person reach the sheet`() = runTest(dispatcher) {
        serving(synced(canInvite = true, canRemove = false, recurring = true))
        val vm = sheet()
        runCurrent()
        val shown = vm.state.value.attendance
        assertEquals("p-petr", shown?.attendees?.single()?.personId)
        assertTrue(shown?.canInvite == true)
        assertFalse(shown?.canRemove == true)
        assertFalse(shown?.invitesByMail == true)
        assertTrue(shown?.changeAsksOccurrence == true)
        vm.close()
    }

    @Test fun `an event nobody is invited to yet shows the section only when the person can invite`() =
        runTest(dispatcher) {
            serving(synced(attendees = emptyList(), canInvite = true))
            val open = sheet()
            runCurrent()
            assertEquals(emptyList(), open.state.value.attendance?.attendees)
            open.close()

            serving(synced(attendees = emptyList(), canInvite = false))
            val closed = sheet()
            runCurrent()
            assertNull(closed.state.value.attendance)
            closed.close()
        }

    @Test fun `an event outside an account calendar invites by mail and asks no occurrence`() = runTest(dispatcher) {
        serving(
            EventAttendance(
                organizer = EventOrganizer("Me", null, isSelf = true),
                attendees = listOf(petr),
                canRespond = false,
                recurring = true,
                canInvite = true,
                canRemove = true,
            ),
        )
        val vm = sheet()
        runCurrent()
        assertTrue(vm.state.value.attendance?.invitesByMail == true)
        assertFalse(vm.state.value.attendance?.changeAsksOccurrence == true)

        vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = true, mailboxId = "m2"))
        runCurrent()
        assertEquals(
            listOf(InviteesCall(EVENT_ID, listOf(EventInvitee(EVA.address, "Eva", "p-eva")), emptyList(), false, "m2")),
            fake.inviteeChanges,
            "Every event of the series",
        )
        vm.close()
    }

    @Test fun `added invitees show at once and the next read reconciles them`() = runTest(dispatcher) {
        serving(synced())
        val vm = sheet()
        runCurrent()

        vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
        assertEquals(listOf("petr@example.test", "eva@example.test"), vm.addresses())
        assertEquals(AttendeeStatus.NEEDS_ACTION, vm.state.value.attendance?.attendees?.last()?.status)
        assertEquals("p-eva", vm.state.value.attendance?.attendees?.last()?.personId)
        runCurrent()
        assertEquals(
            listOf(InviteesCall(EVENT_ID, listOf(EventInvitee(EVA.address, "Eva", "p-eva")), emptyList(), false, null)),
            fake.inviteeChanges,
        )
        assertEquals(listOf("petr@example.test", "eva@example.test"), vm.addresses(), "Kept after the send")

        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(listOf("petr@example.test"), vm.addresses(), "The read shows what the server holds")

        val withEva = petr.copy(name = "Eva", address = "eva@example.test", status = AttendanceStatus.TENTATIVE)
        serving(synced(attendees = listOf(petr, withEva)))
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(AttendeeStatus.TENTATIVE, vm.state.value.attendance?.attendees?.last()?.status)
        vm.close()
    }

    @Test fun `a change of the invitees is something the sheet saves until the server has answered`() =
        runTest(dispatcher) {
            serving(synced())
            val vm = sheet()
            runCurrent()
            for (answer in listOf(RepositoryResult.Content(Unit), RepositoryResult.Failure(FailureKind.REJECTED))) {
                val gate = CompletableDeferred<Unit>()
                fake.onChangeInvitees = {
                    gate.await()
                    answer
                }
                vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
                assertTrue(vm.state.value.saving)
                gate.complete(Unit)
                runCurrent()
                assertFalse(vm.state.value.saving, "$answer")
            }
            vm.close()
        }

    @Test fun `a read that started before the change was taken keeps it shown`() = runTest(dispatcher) {
        serving(synced())
        val vm = sheet()
        runCurrent()
        val taken = CompletableDeferred<Unit>()
        fake.onChangeInvitees = {
            taken.await()
            RepositoryResult.Content(Unit)
        }

        vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(2, fake.attendanceReads.size)
        assertEquals(listOf("petr@example.test", "eva@example.test"), vm.addresses(), "Sent, not taken yet")

        taken.complete(Unit)
        runCurrent()
        assertEquals(listOf("petr@example.test", "eva@example.test"), vm.addresses())
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(listOf("petr@example.test"), vm.addresses())
        vm.close()
    }

    @Test fun `a removed attendee leaves at once and a recurring event sends the occurrence as chosen`() =
        runTest(dispatcher) {
            serving(synced(recurring = true))
            val vm = sheet()
            runCurrent()

            vm.onAction(ItemDetailsAction.RemoveAttendee("PETR@example.test", onlyOccurrence = true))
            assertEquals(emptyList(), vm.addresses())
            assertTrue(vm.state.value.attendance != null, "The section stays while the person can invite")
            vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
            runCurrent()

            assertEquals(listOf(true, false), fake.inviteeChanges.map { it.onlyOccurrence })
            assertEquals(listOf("PETR@example.test"), fake.inviteeChanges.first().remove)
            vm.close()
        }

    @Test fun `a refused change shows the notice and the attendance as read`() = runTest(dispatcher) {
        serving(synced())
        val vm = sheet()
        runCurrent()
        fake.onChangeInvitees = { RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(ItemDetailsAction.RemoveAttendee("petr@example.test", onlyOccurrence = false))
        assertEquals(emptyList(), vm.addresses())
        runCurrent()
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.notice)
        assertEquals(listOf("petr@example.test"), vm.addresses())

        fake.onChangeInvitees = { error("boom") }
        vm.onAction(ItemDetailsAction.DismissNotice)
        vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
        runCurrent()
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        assertEquals(listOf("petr@example.test"), vm.addresses())
        vm.close()
    }

    @Test fun `nothing is changed that the attendance does not allow or before it is read`() = runTest(dispatcher) {
        fake.onAttendance = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val unread = sheet()
        runCurrent()
        unread.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
        runCurrent()
        unread.close()

        serving(synced(canInvite = false, canRemove = false))
        val vm = sheet()
        runCurrent()
        vm.onAction(ItemDetailsAction.Invite(listOf(EVA), onlyOccurrence = false, mailboxId = null))
        vm.onAction(ItemDetailsAction.RemoveAttendee("petr@example.test", onlyOccurrence = false))
        vm.onAction(ItemDetailsAction.Invite(emptyList(), onlyOccurrence = false, mailboxId = null))
        runCurrent()
        assertEquals(listOf("petr@example.test"), vm.addresses())
        assertTrue(fake.inviteeChanges.isEmpty())
        vm.close()
    }

    @Test fun `an attendee with a person opens that person`() = runTest(dispatcher) {
        serving(synced())
        val vm = sheet()
        runCurrent()
        val received = mutableListOf<ItemDetailsEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.OpenPerson("p-petr"))
        runCurrent()
        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.ShowPerson("p-petr")), received)
        collector.cancel()
        vm.close()
    }
}
