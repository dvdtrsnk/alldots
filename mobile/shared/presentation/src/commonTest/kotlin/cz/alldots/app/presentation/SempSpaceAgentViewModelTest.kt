package cz.alldots.app.presentation

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempServerConnect
import cz.alldots.app.domain.SempToolGrant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val finding =
    SempDriftFinding("f1", SempDriftKind.BEHAVIOR, "Creates tasks", false, "Create tasks", "Never create tasks")

private val grant = SempToolGrant("g1", "Create issues", "create_issue", true, false, "s1", "Server s1", true)

/** An action a member needs the right to edit for, and one that is the owner's. */
private val EDITS = listOf(
    SempProjectAgentAction.SaveSection(SempSection.PURPOSE, "New"),
    SempProjectAgentAction.ResolveDrift(SempDriftAnswer.DISMISS),
    SempProjectAgentAction.SetTask("t1", enabled = false),
    SempProjectAgentAction.RunTask("t1"),
    SempProjectAgentAction.OpenTaskForm(null),
)
private val MANAGEMENT = listOf(
    SempProjectAgentAction.SetTool("g1", granted = true),
    SempProjectAgentAction.SetDatabase("d1", SempDatabaseAccess.WRITE),
    SempProjectAgentAction.SyncServer("s1"),
    SempProjectAgentAction.ChooseServer,
    SempProjectAgentAction.DisconnectServer("s1"),
)

@OptIn(ExperimentalCoroutinesApi::class)
class SempSpaceAgentViewModelTest : MainDispatcherTest() {
    private val agent = FakeSempProjectAgentRepository().apply {
        grantsAnswer = RepositoryResult.Content(listOf(grant))
        tasksAnswer = RepositoryResult.Content(listOf(sempTask("t1")))
        driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(finding)))
    }

    private fun TestScope.page(fixture: SempSpaceFixture): SempProjectAgentViewModel {
        val vm = sempAgentFactory(agent, space = fixture.space).projectAgentViewModel("p1")
        runCurrent()
        return vm
    }

    private fun TestScope.act(vm: SempProjectAgentViewModel, action: SempProjectAgentAction) {
        vm.onAction(action)
        runCurrent()
    }

    private fun writes() =
        agent.saves.size + agent.resolutions.size + agent.taskWrites.size + agent.ran.size + agent.grantWrites.size

    @Test fun `the page offers each role what it may do and asks nothing the server would refuse it`() =
        runTest(dispatcher) {
            val cases = listOf(
                Triple(SpaceRole.VIEWER, false, false),
                Triple(SpaceRole.EDITOR, true, false),
                Triple(SpaceRole.OWNER, true, true),
            )
            for ((role, edits, manages) in cases) {
                agent.grantReads = 0
                val fixture = SempSpaceFixture(role)
                val vm = page(fixture)

                val state = vm.state.value
                assertEquals(SempAgentPhase.READY, state.phase, "$role")
                assertTrue(state.inSpace, "$role")
                assertEquals(edits, state.canEdit, "$role")
                assertEquals(manages, state.canManage, "$role")
                assertFalse(state.partialFailure, "$role")
                assertEquals("Help", state.sections.purpose, "$role")
                assertEquals("f1", state.finding?.id, "$role")
                assertEquals(listOf("t1"), state.tasks.map { it.id }, "$role")
                assertEquals(if (manages) 1 else 0, agent.grantReads, "$role")
                assertEquals(if (manages) listOf("servers", "databases p1") else emptyList(), fixture.owner.calls)
                assertEquals(if (manages) listOf("s1") else emptyList(), state.servers.map { it.id }, "$role")
                assertEquals(if (manages) listOf("d1") else emptyList(), state.databases.map { it.id }, "$role")
                vm.close()
            }
        }

    @Test fun `an action the role does not allow changes and requests nothing`() = runTest(dispatcher) {
        for ((role, refused) in listOf(SpaceRole.VIEWER to EDITS + MANAGEMENT, SpaceRole.EDITOR to MANAGEMENT)) {
            val fixture = SempSpaceFixture(role)
            val vm = page(fixture)
            val before = vm.state.value

            refused.forEach { act(vm, it) }

            assertEquals(before, vm.state.value, "$role")
            assertEquals(0, writes(), "$role")
            assertTrue(fixture.owner.calls.isEmpty(), "$role")
            vm.close()
        }
    }

    @Test fun `an editor edits the instructions the tasks and the findings and the owner manages too`() =
        runTest(dispatcher) {
            val editor = page(SempSpaceFixture(SpaceRole.EDITOR))
            EDITS.forEach { act(editor, it) }
            assertEquals(4, writes())
            assertNull(editor.state.value.form?.taskId)
            assertTrue(editor.state.value.form != null)
            editor.close()

            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val owner = page(fixture)
            fixture.owner.calls.clear()
            MANAGEMENT.forEach { act(owner, it) }
            assertEquals(Triple("p1", "g1", true), agent.grantWrites.single())
            assertEquals(
                listOf("setDatabaseAccess p1 d1 WRITE", "sync s1", "servers", "ownServers", "disconnect s1"),
                fixture.owner.calls,
            )
            owner.close()
        }

    @Test fun `a role that cannot be read asks for nothing of the owner's`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(null)
        val vm = page(fixture)

        assertEquals(SempAgentPhase.READY, vm.state.value.phase)
        assertFalse(vm.state.value.canManage)
        assertEquals(0, agent.grantReads)
        assertTrue(fixture.owner.calls.isEmpty())
        vm.close()
    }

    @Test fun `a request refused as the owner's withdraws the owner's sections and reads the role again`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val vm = page(fixture)
            act(vm, SempProjectAgentAction.ChooseServer)
            assertTrue(vm.state.value.choice != null)
            fixture.serverRole = SpaceRole.VIEWER
            agent.onRunTask = { fixture.access.ownerRefused() }
            agent.writeAnswer = sempFailure()

            act(vm, SempProjectAgentAction.RunTask("t1"))

            val state = vm.state.value
            assertEquals(listOf("t1"), agent.ran)
            assertEquals(1, fixture.serverReads)
            assertFalse(state.canManage)
            assertFalse(state.canEdit)
            assertTrue(state.servers.isEmpty() && state.databases.isEmpty())
            assertNull(state.choice)
            assertEquals("Help", state.sections.purpose)
            vm.close()
        }

    @Test fun `the owner's sections return when the server still names the member the owner`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        val vm = page(fixture)

        fixture.access.ownerRefused()
        assertFalse(fixture.access.owner.value)
        runCurrent()

        assertEquals(1, fixture.serverReads)
        assertTrue(vm.state.value.canManage)
        assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
        assertEquals(listOf("d1"), vm.state.value.databases.map { it.id })
        vm.close()
    }

    @Test fun `the owner's sections refused while the page opens are no failure of the page`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER).apply { serverRole = SpaceRole.EDITOR }
        fixture.owner.serversFail = true
        fixture.owner.databasesAnswer = sempFailure()
        fixture.owner.onServers = { fixture.access.ownerRefused() }

        val vm = page(fixture)

        assertEquals(SempAgentPhase.READY, vm.state.value.phase)
        assertFalse(vm.state.value.canManage)
        assertTrue(vm.state.value.canEdit)
        assertFalse(vm.state.value.partialFailure)
        vm.close()
    }

    @Test fun `a member who becomes the owner sees the sections of the owner`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.EDITOR)
        val vm = page(fixture)
        assertTrue(vm.state.value.servers.isEmpty())

        fixture.keptRole = SpaceRole.OWNER
        fixture.access.refresh()
        runCurrent()

        assertTrue(vm.state.value.canManage)
        assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
        assertEquals(listOf("servers", "databases p1"), fixture.owner.calls)
        vm.close()
    }

    @Test fun `a write refused as read-only closes the form and withdraws every edit`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.EDITOR)
        val vm = page(fixture)
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
        assertEquals("t1", vm.state.value.form?.taskId)

        fixture.access.writeRefused()
        runCurrent()

        assertFalse(vm.state.value.canEdit)
        assertNull(vm.state.value.form)
        vm.close()
    }

    @Test fun `a task of a space offers no thread`() = runTest(dispatcher) {
        val vm = page(SempSpaceFixture(SpaceRole.OWNER))
        val effects = mutableListOf<SempProjectAgentEffect>()
        backgroundScope.launch { vm.effects.toList(effects) }

        act(vm, SempProjectAgentAction.OpenTask("t1"))

        assertNull(vm.state.value.tasks.single().threadId)
        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `the servers of the space show their tools and one without tools is listed too`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        fixture.owner.servers = listOf(sempServer("s2", SempServerSync.NEVER), sempServer("s1", SempServerSync.ERROR))
        agent.grantsAnswer = RepositoryResult.Content(listOf(grant, grant.copy("g2", serverId = "s9")))
        val vm = page(fixture)

        val servers = vm.state.value.servers
        assertEquals(listOf("s2", "s1", "s9"), servers.map { it.id })
        assertEquals(listOf(0, 1, 1), servers.map { it.tools.size })
        assertEquals(SempServerConnection("https://s2.example", SempServerSync.NEVER), servers[0].connection)
        assertEquals(SempServerSync.ERROR, servers[1].connection?.sync)
        assertNull(servers[2].connection)
        vm.close()
    }

    @Test fun `a part of the owner's that cannot be read is said on the page`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        fixture.owner.databasesAnswer = sempFailure()
        val vm = page(fixture)

        assertTrue(vm.state.value.partialFailure)
        assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
        vm.close()
    }

    @Test fun `the access to a database switches at once and goes back when the server refuses it`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val vm = page(fixture)

            vm.onAction(SempProjectAgentAction.SetDatabase("d1", SempDatabaseAccess.WRITE))
            assertEquals(SempDatabaseAccess.WRITE, vm.state.value.databases.single().access)
            runCurrent()
            assertEquals("setDatabaseAccess p1 d1 WRITE", fixture.owner.calls.last())
            assertFalse(vm.state.value.changeFailed)

            fixture.owner.writeAnswer = sempFailure()
            act(vm, SempProjectAgentAction.SetDatabase("d1", SempDatabaseAccess.NONE))
            assertEquals(SempDatabaseAccess.WRITE, vm.state.value.databases.single().access)
            assertTrue(vm.state.value.changeFailed)
            vm.close()
        }

    @Test fun `connecting one of the person's own servers lists the copy of the space`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        val vm = page(fixture)

        vm.onAction(SempProjectAgentAction.ChooseServer)
        assertEquals(ChoicesPhase.LOADING, vm.state.value.choice?.phase)
        runCurrent()
        assertEquals(ChoicesPhase.READY, vm.state.value.choice?.phase)
        assertEquals(listOf("own1", "own2"), vm.state.value.choice?.servers?.map { it.id })

        vm.onAction(SempProjectAgentAction.ConnectServer("own2"))
        assertEquals("own2", vm.state.value.choice?.connectingId)
        vm.onAction(SempProjectAgentAction.CloseServerChoice)
        vm.onAction(SempProjectAgentAction.ConnectServer("own1"))
        runCurrent()

        assertEquals(listOf("connect own2"), fixture.owner.calls.filter { it.startsWith("connect") })
        assertNull(vm.state.value.choice)
        assertEquals(listOf("s1", "copy-own2"), vm.state.value.servers.map { it.id })
        vm.close()
    }

    @Test fun `a server that cannot be connected says why and lists nothing new`() = runTest(dispatcher) {
        val cases = listOf(
            RepositoryResult.Content(SempServerConnect.NOT_COPYABLE) to SempConnectFailure.NOT_COPYABLE,
            sempFailure<SempServerConnect>() to SempConnectFailure.FAILED,
        )
        for ((answer, failure) in cases) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            fixture.owner.connectAnswer = answer
            val vm = page(fixture)
            act(vm, SempProjectAgentAction.ChooseServer)

            act(vm, SempProjectAgentAction.ConnectServer("own1"))

            assertEquals(failure, vm.state.value.choice?.failure)
            assertNull(vm.state.value.choice?.connectingId)
            assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
            act(vm, SempProjectAgentAction.CloseServerChoice)
            assertNull(vm.state.value.choice)
            vm.close()
        }
    }

    @Test fun `the person's own servers that cannot be read are an error of the choice only`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        fixture.owner.ownServersAnswer = sempFailure()
        val vm = page(fixture)

        act(vm, SempProjectAgentAction.ChooseServer)

        assertEquals(ChoicesPhase.ERROR, vm.state.value.choice?.phase)
        assertFalse(vm.state.value.partialFailure)
        vm.close()
    }

    @Test fun `a disconnected server leaves the page and one the server kept stays`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        val vm = page(fixture)
        fixture.owner.writeAnswer = sempFailure()

        vm.onAction(SempProjectAgentAction.DisconnectServer("s1"))
        assertEquals(true, vm.state.value.servers.single().connection?.busy)
        runCurrent()
        assertEquals(false, vm.state.value.servers.single().connection?.busy)
        assertTrue(vm.state.value.changeFailed)

        fixture.owner.writeAnswer = sempContent()
        act(vm, SempProjectAgentAction.DisconnectServer("s1"))
        assertTrue(vm.state.value.servers.isEmpty())
        vm.close()
    }

    @Test fun `a sync shows what the server has after it whether it succeeded or not`() = runTest(dispatcher) {
        for ((answer, failed) in listOf(sempContent() to false, sempFailure<Unit>() to true)) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val vm = page(fixture)
            fixture.owner.writeAnswer = answer
            fixture.owner.servers = listOf(sempServer("s1", SempServerSync.ERROR))

            vm.onAction(SempProjectAgentAction.SyncServer("s1"))
            vm.onAction(SempProjectAgentAction.SyncServer("s1"))
            runCurrent()

            assertEquals(1, fixture.owner.calls.count { it == "sync s1" })
            assertEquals(SempServerSync.ERROR, vm.state.value.servers.single().connection?.sync)
            assertEquals(false, vm.state.value.servers.single().connection?.busy)
            assertEquals(failed, vm.state.value.changeFailed)
            vm.close()
        }
    }

    @Test fun `a server disconnected while another one syncs does not come back with the list read for the sync`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            fixture.owner.servers = listOf(sempServer("s1"), sempServer("s2"))
            val vm = page(fixture)
            val listed = CompletableDeferred<Unit>()
            fixture.owner.serversGate = listed

            act(vm, SempProjectAgentAction.SyncServer("s1"))
            act(vm, SempProjectAgentAction.DisconnectServer("s2"))
            listed.complete(Unit)
            runCurrent()

            assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
            assertEquals(false, vm.state.value.servers.single().connection?.busy)
            vm.close()
        }
}
