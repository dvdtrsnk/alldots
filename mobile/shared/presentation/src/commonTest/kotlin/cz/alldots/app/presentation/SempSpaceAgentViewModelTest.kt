package cz.alldots.app.presentation

import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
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
    SempProjectAgentAction.ResolveDrift(SempDriftAnswer.DISMISS),
    SempProjectAgentAction.RunTask("t1"),
    SempProjectAgentAction.SetTask("t1", enabled = false),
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

    private fun TestScope.leave(vm: SempProjectAgentViewModel, section: SempSection, text: String) {
        vm.leave(section, text)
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
            leave(editor, SempSection.PURPOSE, "New")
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
            agent.runAnswer = sempFailure()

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

    private fun TestScope.become(fixture: SempSpaceFixture, role: SpaceRole) {
        fixture.keptRole = role
        backgroundScope.launch { fixture.access.refresh() }
        runCurrent()
    }

    @Test fun `an owner's read that a later one replaced shows nothing`() = runTest(dispatcher) {
        val replacements = listOf<TestScope.(SempSpaceFixture, SempProjectAgentViewModel) -> Unit>(
            { fixture, _ ->
                become(fixture, SpaceRole.EDITOR)
                become(fixture, SpaceRole.OWNER)
            },
            { _, vm -> act(vm, SempProjectAgentAction.Retry) },
        )
        for (replace in replacements) {
            val fixture = SempSpaceFixture(SpaceRole.EDITOR)
            val vm = page(fixture)
            val held = CompletableDeferred<Unit>()
            fixture.owner.serversGate = held
            become(fixture, SpaceRole.OWNER)
            assertTrue(vm.state.value.servers.isEmpty())
            fixture.owner.serversGate = null
            fixture.owner.servers = listOf(sempServer("s1"), sempServer("s2"))

            replace(fixture, vm)
            held.complete(Unit)
            runCurrent()

            assertEquals(listOf("s1", "s2"), vm.state.value.servers.map { it.id })
            assertFalse(vm.state.value.partialFailure)
            vm.close()
        }
    }

    @Test fun `the owner's sections are read again when the ownership was lost while the page opened`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val held = CompletableDeferred<Unit>()
            fixture.owner.serversGate = held
            val vm = page(fixture)
            become(fixture, SpaceRole.EDITOR)
            become(fixture, SpaceRole.OWNER)
            // The held read fails and the next one does not.
            fixture.owner.serversFail = true
            fixture.owner.onServers = { fixture.owner.serversFail = false }

            held.complete(Unit)
            runCurrent()

            assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
            assertFalse(vm.state.value.partialFailure)
            vm.close()
        }

    @Test fun `servers not read after a sync because the ownership lapsed are no failure of the page`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val vm = page(fixture)
            agent.onGrants = {
                agent.onGrants = {}
                fixture.access.ownerRefused()
            }

            act(vm, SempProjectAgentAction.SyncServer("s1"))

            assertEquals(1, fixture.serverReads)
            assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
            assertFalse(vm.state.value.partialFailure)
            vm.close()
        }

    @Test fun `a refused first request of the owner's is the last one`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER).apply { serverRole = SpaceRole.EDITOR }
        agent.onGrants = { fixture.access.ownerRefused() }
        agent.grantsAnswer = sempFailure()

        val vm = page(fixture)

        assertEquals(1, agent.grantReads)
        assertTrue(fixture.owner.calls.isEmpty())
        assertFalse(vm.state.value.canManage || vm.state.value.partialFailure)
        vm.close()
    }

    @Test fun `what a member typed stays on the page when a refused save ends their right to edit`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.EDITOR)
            val vm = page(fixture)
            val save = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
            agent.heldSaves += save
            leave(vm, SempSection.PURPOSE, "Mine")
            fixture.access.writeRefused()
            save.complete(sempFailure())
            runCurrent()
            assertFalse(vm.state.value.canEdit)
            assertEquals("Mine", vm.state.value.sections.purpose)

            leave(vm, SempSection.GENERAL, "Also mine")
            act(vm, SempProjectAgentAction.RetrySave)

            assertEquals(1, agent.saves.size)
            assertEquals(SempSections("Mine", "- read", "", "Also mine"), vm.state.value.sections)
            assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
            vm.close()
        }

    @Test fun `a part another member changed gives way also once the right to edit ended`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.EDITOR)
        val vm = page(fixture)
        val theirs = SempGuidance("Help", "- read", "", "Theirs")
        val conflict = SempGuidanceSave.Conflict(SempGuidanceDocument(theirs, "v7"))
        agent.heldSaves += CompletableDeferred(RepositoryResult.Content(conflict))
        leave(vm, SempSection.ALLOWED, "- write")
        leave(vm, SempSection.PURPOSE, "Mine")
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)
        agent.saves.clear()
        fixture.access.writeRefused()

        vm.leave(SempSection.GENERAL, "Mine", from = "Czech")
        runCurrent()

        assertFalse(vm.state.value.canEdit)
        assertTrue(agent.saves.isEmpty())
        assertEquals("Theirs", vm.state.value.sections.general)
        assertEquals(SempSaveState.CONFLICT, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a part typed during a save is not sent once the right to edit ended`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.EDITOR)
        val vm = page(fixture)
        val save = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
        agent.heldSaves += save
        leave(vm, SempSection.PURPOSE, "Mine")
        leave(vm, SempSection.GENERAL, "Later")

        fixture.access.writeRefused()
        val saved = SempGuidanceDocument(SempGuidance("Mine", "- read", "", "Czech"), "v2")
        save.complete(RepositoryResult.Content(SempGuidanceSave.Saved(saved)))
        runCurrent()

        assertEquals(1, agent.saves.size)
        assertEquals(SempSections("Mine", "- read", "", "Later"), vm.state.value.sections)
        assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
        vm.close()
    }

    @Test fun `a part typed while a finding is answered is not sent once the right to edit ended`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.EDITOR)
            val vm = page(fixture)
            agent.resolveGate = CompletableDeferred()
            act(vm, SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
            leave(vm, SempSection.PURPOSE, "Mine")

            fixture.access.writeRefused()
            agent.resolveGate?.complete(Unit)
            runCurrent()

            assertTrue(agent.saves.isEmpty())
            assertEquals(SempSections("Mine", "- read\n- tasks", "", "Czech"), vm.state.value.sections)
            assertEquals(SempSaveState.FAILED, vm.state.value.saveState)
            vm.close()
        }

    @Test fun `a write refused as read-only withdraws every edit and leaves the form open`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.EDITOR)
        val vm = page(fixture)
        act(vm, SempProjectAgentAction.OpenTaskForm("t1"))
        assertEquals("t1", vm.state.value.form?.taskId)

        fixture.access.writeRefused()
        runCurrent()

        assertFalse(vm.state.value.canEdit)
        act(vm, SempProjectAgentAction.SaveTaskForm("Mine", "Do t1", null))
        assertTrue(agent.edited.isEmpty())
        assertEquals("t1", vm.state.value.form?.taskId)
        act(vm, SempProjectAgentAction.CloseTaskForm)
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

    @Test fun `quick changes of one access go out in order and end at what the server took last`() =
        runTest(dispatcher) {
            val cases = listOf(
                Triple(sempFailure<Unit>(), sempContent(), SempDatabaseAccess.WRITE),
                Triple(sempFailure<Unit>(), sempFailure<Unit>(), SempDatabaseAccess.READ),
                Triple(sempContent(), sempFailure<Unit>(), SempDatabaseAccess.NONE),
            )
            for ((first, second, shown) in cases) {
                val fixture = SempSpaceFixture(SpaceRole.OWNER)
                val answers = List(2) { CompletableDeferred<RepositoryResult<Unit>>() }
                fixture.owner.heldAccess += answers
                val vm = page(fixture)
                fixture.owner.calls.clear()

                act(vm, SempProjectAgentAction.SetDatabase("d1", SempDatabaseAccess.NONE))
                act(vm, SempProjectAgentAction.SetDatabase("d1", SempDatabaseAccess.WRITE))
                assertEquals(listOf("setDatabaseAccess p1 d1 NONE"), fixture.owner.calls)
                answers[0].complete(first)
                runCurrent()
                assertEquals(SempDatabaseAccess.WRITE, vm.state.value.databases.single().access)
                answers[1].complete(second)
                runCurrent()

                assertEquals("setDatabaseAccess p1 d1 WRITE", fixture.owner.calls.last())
                assertEquals(shown, vm.state.value.databases.single().access)
                assertEquals(shown != SempDatabaseAccess.WRITE, vm.state.value.changeFailed)
                vm.close()
            }
        }

    @Test fun `a tool switched while the servers are read again keeps the choice`() = runTest(dispatcher) {
        for (answeredFirst in listOf(true, false)) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            val vm = page(fixture)
            val listed = CompletableDeferred<Unit>()
            fixture.owner.serversGate = listed
            val written = CompletableDeferred<RepositoryResult<Unit>>()
            agent.heldWrites += written
            agent.grantsAnswer = RepositoryResult.Content(listOf(grant))
            act(vm, SempProjectAgentAction.SyncServer("s1"))

            act(vm, SempProjectAgentAction.SetTool("g1", granted = true))
            agent.grantsAnswer = RepositoryResult.Content(listOf(grant.copy(granted = true)))
            if (answeredFirst) written.complete(sempContent())
            runCurrent()
            listed.complete(Unit)
            runCurrent()

            assertTrue(vm.state.value.servers.single().tools.single().granted, "$answeredFirst")
            written.complete(sempContent())
            runCurrent()
            assertTrue(vm.state.value.servers.single().tools.single().granted, "$answeredFirst")
            vm.close()
        }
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

    @Test fun `servers that cannot be read again after a change stay as they were and the page says so`() =
        runTest(dispatcher) {
            val changes = listOf(
                listOf(SempProjectAgentAction.SyncServer("s1")),
                listOf(SempProjectAgentAction.ChooseServer, SempProjectAgentAction.ConnectServer("own1")),
            )
            for (actions in changes) {
                val fixture = SempSpaceFixture(SpaceRole.OWNER)
                val vm = page(fixture)
                fixture.owner.serversFail = true

                actions.forEach { act(vm, it) }

                assertEquals(listOf("s1"), vm.state.value.servers.map { it.id })
                assertEquals(false, vm.state.value.servers.single().connection?.busy)
                assertNull(vm.state.value.choice)
                assertTrue(vm.state.value.partialFailure)
                assertFalse(vm.state.value.changeFailed)
                vm.close()
            }
        }

    @Test fun `a server that is still being read stays busy when another one is listed again`() = runTest(dispatcher) {
        val fixture = SempSpaceFixture(SpaceRole.OWNER)
        val vm = page(fixture)
        val listed = CompletableDeferred<Unit>()
        act(vm, SempProjectAgentAction.ChooseServer)
        fixture.owner.serversGate = listed
        act(vm, SempProjectAgentAction.SyncServer("s1"))
        fixture.owner.serversGate = null

        act(vm, SempProjectAgentAction.ConnectServer("own1"))

        assertEquals(listOf(true, false), vm.state.value.servers.map { it.connection?.busy })
        listed.complete(Unit)
        runCurrent()
        assertEquals(listOf(false, false), vm.state.value.servers.map { it.connection?.busy })
        vm.close()
    }

    @Test fun `of two servers synced at once the list read first does not replace the newer one`() =
        runTest(dispatcher) {
            val fixture = SempSpaceFixture(SpaceRole.OWNER)
            fixture.owner.servers = listOf(sempServer("s1"), sempServer("s2", SempServerSync.NEVER))
            val vm = page(fixture)
            val first = CompletableDeferred<Unit>()
            fixture.owner.serversGate = first
            act(vm, SempProjectAgentAction.SyncServer("s1"))
            fixture.owner.serversGate = null
            fixture.owner.servers = listOf(sempServer("s1"), sempServer("s2", SempServerSync.OK))

            act(vm, SempProjectAgentAction.SyncServer("s2"))
            first.complete(Unit)
            runCurrent()

            assertEquals(SempServerSync.OK, vm.state.value.servers.last().connection?.sync)
            assertEquals(listOf(false, false), vm.state.value.servers.map { it.connection?.busy })
            vm.close()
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
