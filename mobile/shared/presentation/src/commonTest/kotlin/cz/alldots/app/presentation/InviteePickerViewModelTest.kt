package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailAccount
import cz.alldots.app.domain.PersonContact
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val EVA =
    PersonContact("p-eva", "Eva Malá", listOf("eva@work.test", "eva@home.test"), listOf("+420 601 123 456"))
private val KAREL = PersonContact("p-karel", "Karel Zlatý", emptyList(), listOf("602 000 111"))

/** The invitee picker: searching People, picking addresses, saving new ones and handing the invitees over. */
@OptIn(ExperimentalCoroutinesApi::class)
class InviteePickerViewModelTest : MainDispatcherTest() {
    private val people = ScriptedPeopleDirectory()

    private fun picker(
        invitesByMail: Boolean = false,
        mailboxes: ScriptedMailboxRepository = ScriptedMailboxRepository(),
    ) = InviteePickerViewModel(people, mailboxes, invitesByMail)

    private fun serving(vararg found: PersonContact) {
        people.onSearch = { RepositoryResult.Content(found.toList()) }
    }

    private fun InviteePickerViewModel.rows() = state.value.rows.map { Triple(it.kind, it.address, it.phone) }

    @Test fun `a person is found by name with one row for each of their addresses`() = runTest(dispatcher) {
        serving(EVA, KAREL)
        val vm = picker()

        vm.onAction(InviteePickerAction.Search("e"))
        vm.onAction(InviteePickerAction.Search("ev "))
        assertEquals(InviteeSearchPhase.SEARCHING, vm.state.value.phase)
        advanceUntilIdle()

        assertEquals(listOf("ev"), people.searches, "Only the text typing stopped at is searched")
        assertEquals(InviteeSearchPhase.READY, vm.state.value.phase)
        assertEquals(
            listOf(
                Triple(InviteeRowKind.PERSON_ADDRESS, "eva@work.test", null),
                Triple(InviteeRowKind.PERSON_ADDRESS, "eva@home.test", null),
                Triple(InviteeRowKind.MESSAGE, null, "602 000 111"),
            ),
            vm.rows(),
        )
        assertEquals(listOf("p-eva", "p-eva", "p-karel"), vm.state.value.rows.map { it.personId })
        vm.close()
    }

    @Test fun `a typed address no person has is offered as a new invitee`() = runTest(dispatcher) {
        serving()
        val vm = picker()
        vm.onAction(InviteePickerAction.Search("new@example.test"))
        advanceUntilIdle()
        assertEquals(listOf(Triple(InviteeRowKind.NEW_ADDRESS, "new@example.test", null)), vm.rows())

        serving(EVA)
        vm.onAction(InviteePickerAction.Search("EVA@work.test"))
        advanceUntilIdle()
        assertEquals(InviteeRowKind.PERSON_ADDRESS, vm.state.value.rows.first().kind, "The person's own address only")
        assertEquals(2, vm.state.value.rows.size)
        vm.close()
    }

    @Test fun `a typed phone number finds who has it and one nobody has offers a message`() = runTest(dispatcher) {
        serving(EVA, KAREL)
        val vm = picker()
        vm.onAction(InviteePickerAction.Search("601123456"))
        advanceUntilIdle()
        assertEquals(
            listOf(
                Triple(InviteeRowKind.PERSON_ADDRESS, "eva@work.test", null),
                Triple(InviteeRowKind.PERSON_ADDRESS, "eva@home.test", null),
            ),
            vm.rows(),
            "Karel does not have the number",
        )

        vm.onAction(InviteePickerAction.Search("+420 602 000 111"))
        advanceUntilIdle()
        assertEquals(listOf(Triple(InviteeRowKind.MESSAGE, null, "+420 602 000 111")), vm.rows())
        assertEquals("p-karel", vm.state.value.rows.single().personId, "Karel has no address: a message")

        serving()
        vm.onAction(InviteePickerAction.Search("777 888 999"))
        advanceUntilIdle()
        assertEquals(listOf(Triple(InviteeRowKind.MESSAGE, null, "777 888 999")), vm.rows())
        assertNull(vm.state.value.rows.single().personId)
        vm.close()
    }

    @Test fun `a failed search can be retried and clearing the text clears the rows`() = runTest(dispatcher) {
        people.onSearch = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = picker()
        vm.onAction(InviteePickerAction.Search("eva"))
        advanceUntilIdle()
        assertEquals(InviteeSearchPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)

        people.onSearch = { error("boom") }
        vm.onAction(InviteePickerAction.Retry)
        advanceUntilIdle()
        assertEquals(InviteeSearchPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)

        serving(EVA)
        vm.onAction(InviteePickerAction.Retry)
        advanceUntilIdle()
        assertEquals(listOf("eva", "eva", "eva"), people.searches)
        assertEquals(2, vm.state.value.rows.size)

        vm.onAction(InviteePickerAction.Search("  "))
        advanceUntilIdle()
        assertEquals(InviteeSearchPhase.IDLE, vm.state.value.phase)
        assertTrue(vm.state.value.rows.isEmpty())
        assertEquals(3, people.searches.size)
        vm.close()
    }

    @Test fun `picked invitees stay across searches until confirmed`() = runTest(dispatcher) {
        serving(EVA)
        val vm = picker()
        val received = mutableListOf<InviteePickerEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        vm.onAction(InviteePickerAction.Search("eva"))
        advanceUntilIdle()
        assertFalse(vm.state.value.canConfirm)

        vm.onAction(InviteePickerAction.Toggle("eva@home.test"))
        assertEquals(listOf(false, true), vm.state.value.rows.map { it.picked })
        serving()
        vm.onAction(InviteePickerAction.Search("new@example.test"))
        advanceUntilIdle()
        vm.onAction(InviteePickerAction.Toggle("new@example.test"))
        vm.onAction(InviteePickerAction.Toggle("nobody@example.test"))
        assertEquals(listOf("eva@home.test", "new@example.test"), vm.state.value.picked.map { it.address })
        assertEquals(listOf(false, true), vm.state.value.picked.map { it.canChooseSave })
        assertTrue(vm.state.value.canConfirm)

        vm.onAction(InviteePickerAction.Confirm)
        advanceUntilIdle()

        assertTrue(people.created.isEmpty(), "Nothing to save")
        assertEquals(
            listOf<InviteePickerEffect>(
                InviteePickerEffect.Confirmed(
                    listOf(Invitee("eva@home.test", "Eva Malá", "p-eva"), Invitee("new@example.test", null, null)),
                    mailboxId = null,
                ),
            ),
            received,
        )
        collector.cancel()
        vm.close()
    }

    @Test fun `picking a picked address again unpicks it`() = runTest(dispatcher) {
        serving(EVA)
        val vm = picker()
        vm.onAction(InviteePickerAction.Search("eva"))
        advanceUntilIdle()
        vm.onAction(InviteePickerAction.Toggle("eva@work.test"))
        vm.onAction(InviteePickerAction.Toggle("EVA@work.test"))
        assertTrue(vm.state.value.picked.isEmpty())
        assertFalse(vm.state.value.canConfirm)
        vm.close()
    }

    @Test fun `a typed address the person saves to People is created before it is handed over`() =
        runTest(dispatcher) {
            serving()
            val vm = picker()
            val received = mutableListOf<InviteePickerEffect>()
            val collector = launch { vm.effects.collect { received += it } }
            vm.onAction(InviteePickerAction.Search("new@example.test"))
            advanceUntilIdle()
            vm.onAction(InviteePickerAction.Toggle("new@example.test"))
            vm.onAction(InviteePickerAction.SetSaveToPeople("NEW@example.test", save = true))
            assertTrue(vm.state.value.picked.single().savesToPeople)

            people.failCreates(FailureKind.REJECTED)
            vm.onAction(InviteePickerAction.Confirm)
            advanceUntilIdle()
            assertEquals(FailureKind.REJECTED, vm.state.value.notice)
            assertFalse(vm.state.value.saving)
            assertTrue(received.isEmpty(), "Nothing is handed over while a save failed")

            people.onCreate = { name, address ->
                RepositoryResult.Content(PersonContact("p-new", name, listOf(address), emptyList()))
            }
            vm.onAction(InviteePickerAction.DismissNotice)
            vm.onAction(InviteePickerAction.Confirm)
            advanceUntilIdle()

            assertEquals(List(2) { "new@example.test" to "new@example.test" }, people.created)
            assertEquals(
                listOf<InviteePickerEffect>(
                    InviteePickerEffect.Confirmed(listOf(Invitee("new@example.test", null, "p-new")), mailboxId = null),
                ),
                received,
            )
            collector.cancel()
            vm.close()
        }

    @Test fun `an event that invites by mail saves every address without a person once`() = runTest(dispatcher) {
        serving()
        val vm = picker(invitesByMail = true)
        val received = mutableListOf<InviteePickerEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        advanceUntilIdle()
        assertEquals("m1", vm.state.value.mailboxId, "The only mailbox")
        assertTrue(vm.state.value.mailboxes.isEmpty())

        for (address in listOf("a@example.test", "b@example.test")) {
            vm.onAction(InviteePickerAction.Search(address))
            advanceUntilIdle()
            vm.onAction(InviteePickerAction.Toggle(address))
        }
        vm.onAction(InviteePickerAction.SetSaveToPeople("a@example.test", save = false))
        assertEquals(listOf(true, true), vm.state.value.picked.map { it.savesToPeople })
        assertEquals(listOf(false, false), vm.state.value.picked.map { it.canChooseSave })

        people.onCreate = { name, address ->
            if (address.startsWith("b")) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            } else {
                RepositoryResult.Content(PersonContact("p-a", name, listOf(address), emptyList()))
            }
        }
        vm.onAction(InviteePickerAction.Confirm)
        advanceUntilIdle()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertEquals(listOf("p-a", null), vm.state.value.picked.map { it.personId })

        people.onCreate = { name, address ->
            RepositoryResult.Content(PersonContact("p-b", name, listOf(address), emptyList()))
        }
        vm.onAction(InviteePickerAction.Confirm)
        advanceUntilIdle()

        assertEquals(listOf("a@example.test", "b@example.test", "b@example.test"), people.created.map { it.second })
        assertEquals(
            listOf<InviteePickerEffect>(
                InviteePickerEffect.Confirmed(
                    listOf(Invitee("a@example.test", null, "p-a"), Invitee("b@example.test", null, "p-b")),
                    mailboxId = "m1",
                ),
            ),
            received,
        )
        collector.cancel()
        vm.close()
    }

    @Test fun `several mailboxes with an address must be chosen from`() = runTest(dispatcher) {
        serving(EVA)
        val accounts = listOf(
            mailAccount("m1"),
            mailAccount("m2").copy(name = "Work", primaryAddress = "me@work.test"),
            mailAccount("m3").copy(primaryAddress = null),
        )
        val vm =
            picker(invitesByMail = true, mailboxes = ScriptedMailboxRepository(list = MailCall(mailContent(accounts))))
        val received = mutableListOf<InviteePickerEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        advanceUntilIdle()
        assertEquals(
            listOf(InviteMailbox("m1", "Gmail", "me@gmail.com"), InviteMailbox("m2", "Work", "me@work.test")),
            vm.state.value.mailboxes,
        )
        assertNull(vm.state.value.mailboxId)
        assertFalse(vm.state.value.noMailbox)

        vm.onAction(InviteePickerAction.Search("eva"))
        advanceUntilIdle()
        vm.onAction(InviteePickerAction.Toggle("eva@work.test"))
        assertFalse(vm.state.value.canConfirm, "No mailbox yet")
        vm.onAction(InviteePickerAction.Confirm)
        advanceUntilIdle()
        assertTrue(received.isEmpty())

        vm.onAction(InviteePickerAction.SelectMailbox("m2"))
        assertTrue(vm.state.value.canConfirm)
        vm.onAction(InviteePickerAction.Confirm)
        advanceUntilIdle()
        assertTrue(people.created.isEmpty(), "Eva is a person already")
        assertEquals(
            listOf<InviteePickerEffect>(
                InviteePickerEffect.Confirmed(listOf(Invitee("eva@work.test", "Eva Malá", "p-eva")), "m2"),
            ),
            received,
        )
        collector.cancel()
        vm.close()
    }

    @Test fun `mailboxes that cannot be read show a notice and are not asked for otherwise`() = runTest(dispatcher) {
        val vm = picker(
            invitesByMail = true,
            mailboxes = ScriptedMailboxRepository(list = MailCall(mailFailure(FailureKind.UNAVAILABLE))),
        )
        advanceUntilIdle()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertTrue(vm.state.value.mailboxes.isEmpty())
        vm.close()

        val counted = ScriptedMailboxRepository()
        picker(invitesByMail = false, mailboxes = counted).close()
        advanceUntilIdle()
        assertEquals(0, counted.list.count)
    }

    @Test fun `an invitation by mail cannot be confirmed without a mailbox to send it from`() = runTest(dispatcher) {
        // The last value: whether the picker says there is no mailbox; a failed read shows a notice instead.
        val withoutSender = listOf<Triple<String, MailCall<Unit, List<MailAccount>>, Boolean>>(
            Triple("the mailboxes cannot be read", MailCall(mailFailure(FailureKind.UNAVAILABLE)), false),
            Triple(
                "no mailbox has an address",
                MailCall(mailContent(listOf(mailAccount("m1").copy(primaryAddress = null)))),
                true,
            ),
            Triple("there is no mailbox", MailCall(mailContent(emptyList())), true),
        )
        for ((case, list, saysNoMailbox) in withoutSender) {
            serving(EVA)
            val vm = picker(invitesByMail = true, mailboxes = ScriptedMailboxRepository(list = list))
            val received = mutableListOf<InviteePickerEffect>()
            val collector = launch { vm.effects.collect { received += it } }
            advanceUntilIdle()
            vm.onAction(InviteePickerAction.Search("eva"))
            advanceUntilIdle()
            vm.onAction(InviteePickerAction.Toggle("eva@work.test"))
            assertNull(vm.state.value.mailboxId, case)
            assertFalse(vm.state.value.canConfirm, case)
            assertEquals(saysNoMailbox, vm.state.value.noMailbox, case)
            vm.onAction(InviteePickerAction.Confirm)
            advanceUntilIdle()
            assertTrue(received.isEmpty(), case)
            collector.cancel()
            vm.close()
        }
    }

    @Test fun `closing ends a search on its way and a closed picker ignores actions`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        people.onSearch = {
            gate.await()
            RepositoryResult.Content(listOf(EVA))
        }
        val vm = picker()
        vm.onAction(InviteePickerAction.Search("eva"))
        advanceUntilIdle()
        vm.close()
        vm.close()
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(InviteeSearchPhase.SEARCHING, vm.state.value.phase)
        assertTrue(vm.state.value.rows.isEmpty())

        vm.onAction(InviteePickerAction.Search("karel"))
        runCurrent()
        assertEquals("eva", vm.state.value.query)
    }
}
