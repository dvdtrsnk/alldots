package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceOutcome
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val OTHERS = listOf(
    SpaceRole.EDITOR to TEAM.copy(role = SpaceRole.EDITOR),
    SpaceRole.VIEWER to TEAM,
)

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceSettingsViewModelTest : MainDispatcherTest() {
    private fun viewModel(spaces: FakeSpaces, spaceId: String = "s1") =
        SpacesViewModelFactory(spaces).spaceSettingsViewModel(spaceId)

    private fun TestScope.effectsOf(vm: SpaceSettingsViewModel): List<SpaceSettingsEffect> {
        val effects = mutableListOf<SpaceSettingsEffect>()
        backgroundScope.launch { vm.effects.collect { effects += it } }
        return effects
    }

    /** A space the person is [role] in, with the members the fake holds. */
    private fun asMember(role: SpaceRole) = FakeSpaces(spaces = listOf(FAMILY.copy(role = role)))

    private val jana = SpaceMemberRow("u1", "Jana", SpaceRole.OWNER)
    private val petr = SpaceMemberRow("u2", "u2@example.com", SpaceRole.EDITOR)
    private val eva = SpaceMemberRow("u3", "Eva", SpaceRole.VIEWER)

    @Test fun `the owner sees the profile the active members and the pending invitations`() = runTest(dispatcher) {
        val vm = viewModel(FakeSpaces())
        assertEquals(SpaceSettingsState(), vm.state.value)
        runCurrent()
        val state = vm.state.value
        assertEquals(SpaceSettingsPhase.CONTENT, state.phase)
        assertEquals(SpaceRole.OWNER, state.role)
        assertEquals(listOf("Rodina", "Europe/Prague", "cs"), listOf(state.name, state.timezone, state.locale))
        assertEquals(listOf(jana, petr, eva), state.members)
        assertEquals(listOf(SpaceInvitationRow("i1", "a@example.com", SpaceRole.EDITOR)), state.invitations)
        vm.close()
    }

    @Test fun `an editor and a viewer see the profile and the members but no invitations`() = runTest(dispatcher) {
        OTHERS.forEach { (role, _) ->
            val vm = viewModel(asMember(role))
            runCurrent()
            assertEquals(role, vm.state.value.role)
            assertEquals(listOf(jana, petr, eva), vm.state.value.members)
            assertTrue(vm.state.value.invitations.isEmpty())
            vm.close()
        }
    }

    @Test fun `the owner edits the name the time zone and the locale and reads them back`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.SaveProfile("Domov", "UTC", "cs"))
        assertTrue(vm.state.value.working)
        runCurrent()
        assertEquals(1, spaces.writes.size)
        assertTrue(spaces.writes.single().endsWith("SpaceProfileChange(name=Domov, timezone=UTC, locale=null)"))
        assertEquals(listOf("Domov", "UTC", "cs"), vm.state.value.let { listOf(it.name, it.timezone, it.locale) })
        assertEquals(false, vm.state.value.working)
        vm.onAction(SpaceSettingsAction.SaveProfile("Domov", "UTC", "cs"))
        runCurrent()
        assertEquals(1, spaces.writes.size)
        vm.close()
    }

    @Test fun `a member who is not the owner gets no owner action and leaves`() = runTest(dispatcher) {
        OTHERS.forEach { (role, _) ->
            val spaces = asMember(role)
            val vm = viewModel(spaces)
            val effects = effectsOf(vm)
            runCurrent()
            listOf(
                SpaceSettingsAction.SaveProfile("Domov", "UTC", "en"),
                SpaceSettingsAction.Invite("a@example.com", SpaceRole.EDITOR),
                SpaceSettingsAction.Revoke("i1"),
                SpaceSettingsAction.ChangeRole("u3", SpaceRole.EDITOR),
                SpaceSettingsAction.Remove("u3"),
                SpaceSettingsAction.TransferOwnership("u3"),
                SpaceSettingsAction.Delete("Rodina"),
            ).forEach(vm::onAction)
            runCurrent()
            assertTrue(spaces.writes.isEmpty(), role.name)

            vm.onAction(SpaceSettingsAction.Leave)
            runCurrent()
            assertEquals(listOf("leave s1"), spaces.writes)
            assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
            assertTrue(vm.isClosed)
        }
    }

    @Test fun `the owner cannot leave`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.Leave)
        runCurrent()
        assertTrue(spaces.writes.isEmpty())
        vm.close()
    }

    @Test fun `an invitation is confirmed the same whatever the server knows of the address`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        val confirmations = listOf("known@example.com", "stranger@example.com").map { email ->
            vm.onAction(SpaceSettingsAction.Invite(email, SpaceRole.VIEWER))
            runCurrent()
            vm.state.value.let { it.invitationSent to it.writeFailure }
        }
        assertEquals(listOf(true to null, true to null), confirmations)
        assertEquals(
            listOf("invite s1 known@example.com VIEWER", "invite s1 stranger@example.com VIEWER"),
            spaces.writes,
        )
        assertEquals(
            listOf("a@example.com", "known@example.com", "stranger@example.com"),
            vm.state.value.invitations.map { it.email },
        )
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        runCurrent()
        assertEquals(false, vm.state.value.invitationSent)
        vm.close()
    }

    @Test fun `an invitation as an owner is not sent`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.Invite("a@example.com", SpaceRole.OWNER))
        runCurrent()
        assertTrue(spaces.writes.isEmpty())
        vm.close()
    }

    @Test fun `revoking an invitation reads the invitations again`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.Revoke("unknown"))
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        runCurrent()
        assertEquals(listOf("revoke s1 i1"), spaces.writes)
        assertTrue(vm.state.value.invitations.isEmpty())
        vm.close()
    }

    @Test fun `a role change a removal and a transfer are read back`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()

        vm.onAction(SpaceSettingsAction.ChangeRole("u3", SpaceRole.EDITOR))
        runCurrent()
        assertEquals(SpaceRole.EDITOR, vm.state.value.members.first { it.userId == "u3" }.role)

        vm.onAction(SpaceSettingsAction.Remove("u3"))
        runCurrent()
        assertEquals(listOf(jana, petr), vm.state.value.members)

        vm.onAction(SpaceSettingsAction.TransferOwnership("u2"))
        runCurrent()
        assertEquals(
            listOf("role s1 u3 EDITOR", "remove s1 u3", "transfer s1 u2"),
            spaces.writes,
        )
        assertEquals(SpaceRole.OWNER, vm.state.value.members.first { it.userId == "u2" }.role)
        assertEquals(SpaceRole.EDITOR, vm.state.value.members.first { it.userId == "u1" }.role)
        assertEquals(SpaceRole.EDITOR, vm.state.value.role)
        assertTrue(vm.state.value.invitations.isEmpty())
        vm.close()
    }

    @Test fun `the owner cannot be changed removed or made owner again and strangers are not touched`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            runCurrent()
            listOf(
                SpaceSettingsAction.ChangeRole("u1", SpaceRole.VIEWER),
                SpaceSettingsAction.ChangeRole("u3", SpaceRole.OWNER),
                SpaceSettingsAction.ChangeRole("u4", SpaceRole.EDITOR),
                SpaceSettingsAction.Remove("u1"),
                SpaceSettingsAction.Remove("u4"),
                SpaceSettingsAction.TransferOwnership("u1"),
                SpaceSettingsAction.TransferOwnership("u4"),
                SpaceSettingsAction.TransferOwnership("nobody"),
            ).forEach(vm::onAction)
            runCurrent()
            assertTrue(spaces.writes.isEmpty())
            vm.close()
        }

    @Test fun `deletion is sent only with the exact name and ends the screen`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        val effects = effectsOf(vm)
        runCurrent()
        listOf("rodina", "Rodina ", "", "Tým").forEach { vm.onAction(SpaceSettingsAction.Delete(it)) }
        runCurrent()
        assertTrue(spaces.writes.isEmpty())
        assertTrue(effects.isEmpty())

        vm.onAction(SpaceSettingsAction.Delete("Rodina"))
        runCurrent()
        assertEquals(listOf("delete s1 Rodina"), spaces.writes)
        assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
        assertTrue(vm.isClosed)
    }

    @Test fun `a space that is not in the list ends the screen`() = runTest(dispatcher) {
        val vm = viewModel(FakeSpaces(spaces = listOf(TEAM)))
        val effects = effectsOf(vm)
        runCurrent()
        assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
        assertTrue(vm.isClosed)
    }

    @Test fun `losing the space after a write ends the screen`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        val effects = effectsOf(vm)
        runCurrent()
        spaces.spaces = emptyList()
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        runCurrent()
        assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
        assertTrue(vm.isClosed)
    }

    @Test fun `a write of the space the server answers as unknown ends the screen`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        val effects = effectsOf(vm)
        runCurrent()
        spaces.refusal = SpaceRefusal.NOT_FOUND
        vm.onAction(SpaceSettingsAction.SaveProfile("Domov", "UTC", "cs"))
        runCurrent()
        assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
        assertTrue(vm.isClosed)
    }

    /** Each action that names a member or an invitation, which the server may not have any more. */
    private val onARow = listOf(
        SpaceSettingsAction.Remove("u3"),
        SpaceSettingsAction.ChangeRole("u3", SpaceRole.EDITOR),
        SpaceSettingsAction.TransferOwnership("u3"),
        SpaceSettingsAction.Revoke("i1"),
    )

    @Test fun `an action on a member or an invitation that is gone shows who is there now`() = runTest(dispatcher) {
        onARow.forEach { action ->
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            val effects = effectsOf(vm)
            runCurrent()
            spaces.refusal = SpaceRefusal.NOT_FOUND
            spaces.members = spaces.members.filterNot { it.userId == "u3" }
            spaces.invitations = emptyList()

            vm.onAction(action)
            runCurrent()

            val state = vm.state.value
            assertEquals(1, spaces.writes.size, "$action")
            assertEquals(listOf(jana, petr), state.members, "$action")
            assertTrue(state.invitations.isEmpty(), "$action")
            assertEquals(false, state.working, "$action")
            assertNull(state.writeFailure, "$action")
            assertTrue(effects.isEmpty(), "$action")
            vm.close()
        }
    }

    @Test fun `an action on a member or an invitation of a space that is gone ends the screen`() = runTest(dispatcher) {
        onARow.forEach { action ->
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            val effects = effectsOf(vm)
            runCurrent()
            spaces.refusal = SpaceRefusal.NOT_FOUND
            spaces.spaces = emptyList()

            vm.onAction(action)
            runCurrent()

            assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects, "$action")
            assertTrue(vm.isClosed, "$action")
        }
    }

    @Test fun `each refusal code reaches the state as its own failure`() = runTest(dispatcher) {
        val refusals = listOf(
            SpaceRefusal.OWNER_REQUIRED to SpaceSettingsAction.Revoke("i1"),
            SpaceRefusal.MEMBER_IS_OWNER to SpaceSettingsAction.Remove("u3"),
            SpaceRefusal.RATE_LIMITED to SpaceSettingsAction.Invite("a@example.com", SpaceRole.EDITOR),
            SpaceRefusal.VALIDATION_FAILED to SpaceSettingsAction.SaveProfile("", "UTC", "cs"),
        )
        refusals.forEach { (refusal, action) ->
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            runCurrent()
            spaces.refusal = refusal
            vm.onAction(action)
            runCurrent()
            assertEquals(SpaceFailure(null, refusal), vm.state.value.writeFailure, refusal.name)
            assertEquals(SpaceSettingsPhase.CONTENT, vm.state.value.phase)
            assertEquals(false, vm.state.value.working)
            vm.onAction(SpaceSettingsAction.DismissFailure)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

        val spaces = asMember(SpaceRole.EDITOR)
        val vm = viewModel(spaces)
        runCurrent()
        spaces.refusal = SpaceRefusal.OWNER_CANNOT_LEAVE
        vm.onAction(SpaceSettingsAction.Leave)
        runCurrent()
        assertEquals(SpaceFailure(null, SpaceRefusal.OWNER_CANNOT_LEAVE), vm.state.value.writeFailure)
        assertTrue(!vm.isClosed)
        vm.close()
    }

    @Test fun `a write that fails without a refusal keeps its kind`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            runCurrent()
            spaces.failure = FailureKind.UNAVAILABLE
            vm.onAction(SpaceSettingsAction.Revoke("i1"))
            runCurrent()
            assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a failed load is an error and retry loads again`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = viewModel(spaces)
        runCurrent()
        assertEquals(
            SpaceSettingsState(SpaceSettingsPhase.ERROR, SpaceFailure(FailureKind.UNAVAILABLE)),
            vm.state.value,
        )
        spaces.spacesStep = null
        vm.onAction(SpaceSettingsAction.Retry)
        assertEquals(SpaceSettingsState(), vm.state.value)
        runCurrent()
        assertEquals(SpaceSettingsPhase.CONTENT, vm.state.value.phase)
        vm.close()
    }

    @Test fun `a write whose reading again fails keeps the content and says why`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        runCurrent()
        assertEquals(SpaceSettingsPhase.CONTENT, vm.state.value.phase)
        assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        assertEquals(false, vm.state.value.working)
        vm.close()
    }

    @Test fun `every member makes replaces and revokes their own feed link and sees its address once`() =
        runTest(dispatcher) {
            (listOf(SpaceRole.OWNER) + OTHERS.map { it.first }).forEach { role ->
                val spaces = asMember(role)
                val vm = viewModel(spaces)
                runCurrent()
                assertEquals(false, vm.state.value.feedLinkActive)
                assertNull(vm.state.value.feedLinkCreatedAt)

                vm.onAction(SpaceSettingsAction.RevokeFeedLink)
                vm.onAction(SpaceSettingsAction.ReplaceFeedLink)
                runCurrent()
                assertTrue(spaces.writes.isEmpty())

                vm.onAction(SpaceSettingsAction.CreateFeedLink)
                runCurrent()
                var state = vm.state.value
                assertEquals(true, state.feedLinkActive)
                assertEquals("2026-12-20T10:00:01.000Z", state.feedLinkCreatedAt)
                assertEquals("https://s.example/api/calendar/feeds/token1", state.feedLinkUrl)
                assertEquals(false, state.working)

                vm.onAction(SpaceSettingsAction.CreateFeedLink)
                runCurrent()
                assertEquals(listOf("feedLink s1"), spaces.writes)

                vm.onAction(SpaceSettingsAction.ReplaceFeedLink)
                runCurrent()
                state = vm.state.value
                assertEquals("https://s.example/api/calendar/feeds/token2", state.feedLinkUrl)
                assertEquals("2026-12-20T10:00:02.000Z", state.feedLinkCreatedAt)

                vm.onAction(SpaceSettingsAction.RevokeFeedLink)
                runCurrent()
                state = vm.state.value
                assertEquals(false, state.feedLinkActive)
                assertNull(state.feedLinkCreatedAt)
                assertNull(state.feedLinkUrl)
                assertEquals(listOf("feedLink s1", "feedLink s1", "revokeFeedLink s1"), spaces.writes)
                vm.close()
            }
        }

    @Test fun `the address of a new link goes away with the next write that succeeds`() = runTest(dispatcher) {
        val vm = viewModel(FakeSpaces())
        runCurrent()
        vm.onAction(SpaceSettingsAction.CreateFeedLink)
        runCurrent()
        assertTrue(vm.state.value.feedLinkUrl != null)
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        runCurrent()
        assertNull(vm.state.value.feedLinkUrl)
        assertEquals(true, vm.state.value.feedLinkActive)
        vm.close()
    }

    @Test fun `a feed link write that fails keeps the previous link and says why`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.CreateFeedLink)
        runCurrent()
        val before = vm.state.value

        spaces.refusal = SpaceRefusal.RATE_LIMITED
        vm.onAction(SpaceSettingsAction.ReplaceFeedLink)
        runCurrent()
        assertEquals(before.copy(writeFailure = SpaceFailure(null, SpaceRefusal.RATE_LIMITED)), vm.state.value)

        spaces.refusal = null
        spaces.failure = FailureKind.UNAVAILABLE
        vm.onAction(SpaceSettingsAction.RevokeFeedLink)
        runCurrent()
        assertEquals(before.copy(writeFailure = SpaceFailure(FailureKind.UNAVAILABLE)), vm.state.value)
        vm.close()
    }

    @Test fun `a new link keeps its address when reading the space again fails after the write`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            runCurrent()
            spaces.feedLinkRead = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            vm.onAction(SpaceSettingsAction.CreateFeedLink)
            runCurrent()

            val state = vm.state.value
            assertEquals(SpaceSettingsPhase.CONTENT, state.phase)
            assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), state.writeFailure)
            assertEquals("https://s.example/api/calendar/feeds/token1", state.feedLinkUrl)
            assertEquals(true, state.feedLinkActive)
            assertEquals(false, state.working)
            vm.close()
        }

    @Test fun `a revoked link is gone from the state when reading the space again fails after the write`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = viewModel(spaces)
            runCurrent()
            vm.onAction(SpaceSettingsAction.CreateFeedLink)
            runCurrent()
            assertEquals(true, vm.state.value.feedLinkActive)
            spaces.feedLinkRead = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

            vm.onAction(SpaceSettingsAction.RevokeFeedLink)
            runCurrent()

            val state = vm.state.value
            assertEquals(SpaceSettingsPhase.CONTENT, state.phase)
            assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), state.writeFailure)
            assertEquals(false, state.feedLinkActive)
            assertEquals(null, state.feedLinkCreatedAt)
            assertEquals(null, state.feedLinkUrl)
            assertEquals(false, state.working)
            vm.close()
        }

    @Test fun `a feed link that cannot be read fails the load and a lost space ends the screen`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            spaces.feedLinkRead = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            val vm = viewModel(spaces)
            runCurrent()
            assertEquals(SpaceSettingsPhase.ERROR, vm.state.value.phase)
            assertEquals(SpaceFailure(FailureKind.UNAVAILABLE), vm.state.value.failure)
            vm.close()

            spaces.feedLinkRead = RepositoryResult.Content(SpaceOutcome.Refused(SpaceRefusal.NOT_FOUND))
            val gone = viewModel(spaces)
            val effects = effectsOf(gone)
            runCurrent()
            assertEquals(listOf<SpaceSettingsEffect>(SpaceSettingsEffect.Close), effects)
            gone.close()
        }

    @Test fun `a second write waits while one runs`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = viewModel(spaces)
        runCurrent()
        vm.onAction(SpaceSettingsAction.Revoke("i1"))
        vm.onAction(SpaceSettingsAction.Remove("u3"))
        runCurrent()
        assertEquals(listOf("revoke s1 i1"), spaces.writes)
        vm.close()
    }

    @Test fun `a load that was superseded and answers late is not published`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val spaces = FakeSpaces()
        spaces.spacesStep = {
            gate.await()
            RepositoryResult.Content(listOf<Space>(FAMILY.copy(name = "Late")))
        }
        val vm = viewModel(spaces)
        runCurrent()
        spaces.spacesStep = null
        vm.onAction(SpaceSettingsAction.Retry)
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals("Rodina", vm.state.value.name)
        assertEquals(1, spaces.spaceReadCancellations)
        vm.close()
    }

    @Test fun `an owner and an editor read and set their switch and a viewer has none`() = runTest(dispatcher) {
        listOf(SpaceRole.OWNER, SpaceRole.EDITOR).forEach { role ->
            val spaces = asMember(role).apply { writeThrough = true }
            val vm = viewModel(spaces)
            runCurrent()
            assertEquals(true, vm.state.value.writeThrough, role.name)

            vm.onAction(SpaceSettingsAction.SetWriteThrough(false))
            runCurrent()
            assertEquals(listOf("writeThrough s1 false"), spaces.writes, role.name)
            assertEquals(false, vm.state.value.writeThrough, role.name)

            vm.onAction(SpaceSettingsAction.SetWriteThrough(true))
            runCurrent()
            assertEquals(true, vm.state.value.writeThrough, role.name)
            vm.close()
        }

        val viewer = asMember(SpaceRole.VIEWER).apply { writeThrough = true }
        val vm = viewModel(viewer)
        runCurrent()
        vm.onAction(SpaceSettingsAction.SetWriteThrough(false))
        runCurrent()
        assertEquals(false, vm.state.value.writeThrough)
        assertTrue(viewer.writes.isEmpty())
        vm.close()
    }

    @Test fun `a switch that fails to save keeps its previous value and says why`() = runTest(dispatcher) {
        val spaces = FakeSpaces().apply { writeThrough = true }
        val vm = viewModel(spaces)
        runCurrent()
        val before = vm.state.value

        spaces.failure = FailureKind.UNAVAILABLE
        vm.onAction(SpaceSettingsAction.SetWriteThrough(false))
        runCurrent()
        assertEquals(before.copy(writeFailure = SpaceFailure(FailureKind.UNAVAILABLE)), vm.state.value)

        spaces.failure = null
        spaces.refusal = SpaceRefusal.RATE_LIMITED
        vm.onAction(SpaceSettingsAction.SetWriteThrough(false))
        runCurrent()
        assertEquals(before.copy(writeFailure = SpaceFailure(null, SpaceRefusal.RATE_LIMITED)), vm.state.value)
        assertEquals(true, vm.state.value.writeThrough)
        vm.close()
    }

    @Test fun `closing cancels the load and ignores later actions and clearing the store does the same`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            spaces.spacesStep = { awaitCancellation() }
            val vm = viewModel(spaces)
            runCurrent()
            vm.close()
            runCurrent()
            assertEquals(1, spaces.spaceReadCancellations)
            vm.onAction(SpaceSettingsAction.Retry)
            vm.onAction(SpaceSettingsAction.Revoke("i1"))
            runCurrent()
            assertEquals(1, spaces.spaceReadCancellations)
            assertTrue(spaces.writes.isEmpty())

            val stored = FakeSpaces()
            stored.spacesStep = { awaitCancellation() }
            val store = ViewModelStore()
            val owned = store.provide { viewModel(stored) }
            runCurrent()
            store.clear()
            runCurrent()
            assertTrue(owned.isClosed)
            assertEquals(1, stored.spaceReadCancellations)
        }

    @Test fun `the settings show the server's members and not the ones kept on the device`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        spaces.keptMembers = spaces.members.filter { it.userId == "u1" }
        val vm = viewModel(spaces)
        runCurrent()

        assertEquals(listOf(jana, petr, eva), vm.state.value.members)
        vm.close()
    }
}
