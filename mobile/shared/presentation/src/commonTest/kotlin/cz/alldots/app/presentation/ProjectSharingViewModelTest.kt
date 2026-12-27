package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.ProjectSharingPreview
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceFeedLink
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val SHARING_JANA = ProjectPersonRow("u1", "Jana", SpaceRole.OWNER)
private val SHARING_PETR = ProjectPersonRow("u2", "u2@example.com", SpaceRole.EDITOR)
private val SHARING_EVA = ProjectPersonRow("u3", "Eva", SpaceRole.VIEWER)
private val SHARING_INVITATION = ProjectPendingInvitationRow("i1", "a@example.com", SpaceRole.EDITOR)
private val SHARING_FRIEND = ProjectInvitee("friend@example.com", SpaceRole.VIEWER)

private val SHARING_ACTIVE_LINK = SpaceFeedLink(active = true, createdAt = "2026-12-20T09:00:00.000Z")

private val SHARING_EVENTS = listOf(BlockingEvent("e1", "Kotel", "2027-03-14", "jana@example.com"))

private val SHARING_EVENT_OBSTACLES =
    listOf(ProjectTransferObstacle.EVENTS_NOT_SAVED, ProjectTransferObstacle.CALENDAR_SIGN_IN)

/** A move that failed for [obstacle], with its events when events are what stands in the way. */
private fun sharingFailed(direction: ProjectTransferDirection, obstacle: ProjectTransferObstacle?) =
    sharingOf(ProjectSharingStatus.FAILED, failed = direction).copy(
        obstacle = obstacle,
        obstacleEvents = if (obstacle in SHARING_EVENT_OBSTACLES) SHARING_EVENTS else emptyList(),
    )

private val SHARING_ALL_ROLES = SpaceRole.entries.toSet()
private val SHARING_OWNER_ONLY = setOf(SpaceRole.OWNER)

/** One action of a shared project, who may do it and what it writes. */
private class ActionCase(val action: ProjectSharingAction, val roles: Set<SpaceRole>, val written: String)

private val SHARING_SHARED_ACTIONS = listOf(
    ActionCase(
        ProjectSharingAction.Invite("new@example.com", SpaceRole.EDITOR),
        SHARING_OWNER_ONLY,
        "invite s1 new@example.com EDITOR",
    ),
    ActionCase(ProjectSharingAction.Revoke("i1"), SHARING_OWNER_ONLY, "revoke s1 i1"),
    ActionCase(ProjectSharingAction.ChangeRole("u2", SpaceRole.VIEWER), SHARING_OWNER_ONLY, "role s1 u2 VIEWER"),
    ActionCase(ProjectSharingAction.Remove("u3"), SHARING_OWNER_ONLY, "remove s1 u3"),
    ActionCase(ProjectSharingAction.HandOver("u2"), SHARING_OWNER_ONLY, "transfer s1 u2"),
    ActionCase(
        ProjectSharingAction.SetCalendarWriteThrough(false),
        setOf(SpaceRole.OWNER, SpaceRole.EDITOR),
        "writeThrough s1 false",
    ),
    ActionCase(ProjectSharingAction.ReplaceFeedLink, SHARING_ALL_ROLES, "feedLink s1"),
    ActionCase(ProjectSharingAction.RevokeFeedLink, SHARING_ALL_ROLES, "revokeFeedLink s1"),
    ActionCase(ProjectSharingAction.End(trash = false), SHARING_OWNER_ONLY, "end p1 false"),
    ActionCase(ProjectSharingAction.Leave, setOf(SpaceRole.EDITOR, SpaceRole.VIEWER), "leave s1"),
)

@OptIn(ExperimentalCoroutinesApi::class)
@Suppress("LargeClass") // The rows of one ViewModel share its helpers.
class ProjectSharingViewModelTest : MainDispatcherTest() {
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 8)

    private fun TestScope.opened(sharing: FakeSharing, spaces: FakeSpaces = FakeSpaces()): ProjectSharingViewModel =
        ProjectSharingViewModelFactory(sharing, spaces, changes).sharingViewModel(PROJECT).also { runCurrent() }

    private fun TestScope.effectsOf(vm: ProjectSharingViewModel): List<ProjectSharingEffect> {
        val effects = mutableListOf<ProjectSharingEffect>()
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        return effects
    }

    private fun TestScope.does(vm: ProjectSharingViewModel, action: ProjectSharingAction) {
        vm.onAction(action)
        runCurrent()
    }

    private fun TestScope.windowChanged() {
        changes.tryEmit(Unit)
        runCurrent()
    }

    private fun TestScope.pass(millis: Long) {
        advanceTimeBy(millis)
        runCurrent()
    }

    private fun shared(role: SpaceRole = SpaceRole.OWNER) = FakeSharing(sharingOf(ProjectSharingStatus.SHARED, role))

    /** A preview of the sharing with [SHARING_FRIEND] to invite. */
    private fun TestScope.previewing(
        sharing: FakeSharing,
        spaces: FakeSpaces = FakeSpaces(),
    ): ProjectSharingViewModel = opened(sharing, spaces).also {
        does(it, ProjectSharingAction.Continue(listOf(SHARING_FRIEND)))
    }

    private class StateCase(
        val status: ProjectSharingStatus,
        val role: SpaceRole,
        val phase: ProjectSharingPhase,
        val failed: ProjectTransferDirection? = null,
        val people: List<ProjectPersonRow> = emptyList(),
        val invitations: List<ProjectPendingInvitationRow> = emptyList(),
    )

    @Test fun `each state of the sharing shows its phase and what that phase lists`() = runTest(dispatcher) {
        val everyone = listOf(SHARING_JANA, SHARING_PETR, SHARING_EVA)
        listOf(
            StateCase(ProjectSharingStatus.NONE, SpaceRole.OWNER, ProjectSharingPhase.NONE),
            StateCase(ProjectSharingStatus.PREPARING, SpaceRole.OWNER, ProjectSharingPhase.PREPARING),
            StateCase(
                ProjectSharingStatus.SHARED,
                SpaceRole.OWNER,
                ProjectSharingPhase.SHARED,
                people = everyone,
                invitations = listOf(SHARING_INVITATION),
            ),
            StateCase(ProjectSharingStatus.SHARED, SpaceRole.EDITOR, ProjectSharingPhase.SHARED, people = everyone),
            StateCase(ProjectSharingStatus.SHARED, SpaceRole.VIEWER, ProjectSharingPhase.SHARED, people = everyone),
            StateCase(ProjectSharingStatus.ENDING, SpaceRole.OWNER, ProjectSharingPhase.ENDING),
            StateCase(
                ProjectSharingStatus.FAILED,
                SpaceRole.OWNER,
                ProjectSharingPhase.NONE,
                failed = ProjectTransferDirection.SHARE,
            ),
            StateCase(
                ProjectSharingStatus.FAILED,
                SpaceRole.OWNER,
                ProjectSharingPhase.SHARED,
                failed = ProjectTransferDirection.RETURN,
                people = everyone,
                invitations = listOf(SHARING_INVITATION),
            ),
        ).forEach { case ->
            val label = "${case.status} ${case.role} ${case.failed}"
            val vm = opened(FakeSharing(sharingOf(case.status, case.role, case.failed)))
            val state = vm.state.value
            assertEquals(case.phase, state.phase, label)
            assertEquals("Chalupa", state.projectName, label)
            assertEquals(case.role, state.role, label)
            assertEquals(case.failed, state.failedTransfer, label)
            assertEquals(case.people, state.people, label)
            assertEquals(case.invitations, state.invitations, label)
            vm.close()
        }
    }

    @Test fun `a part of a shared project shows the name and people of the root and an end names the root`() =
        runTest(dispatcher) {
            val sharing = FakeSharing(
                sharingOf(ProjectSharingStatus.SHARED, rootProjectId = "root", name = "Dům"),
            )
            val vm = opened(sharing)
            assertEquals("Dům", vm.state.value.projectName)
            assertTrue(vm.state.value.isPartOfShared)
            assertEquals(listOf(SHARING_JANA, SHARING_PETR, SHARING_EVA), vm.state.value.people)
            does(vm, ProjectSharingAction.End(trash = false))
            assertEquals(listOf("end root false"), sharing.sent)
            vm.close()
        }

    @Test fun `nothing but reads is sent before the person confirms`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        val spaces = FakeSpaces()
        val vm = previewing(sharing, spaces)
        assertEquals(ProjectSharingPhase.PREVIEW, vm.state.value.phase)
        assertEquals(contents(), vm.state.value.contents)
        does(vm, ProjectSharingAction.Back)
        assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
        assertEquals(listOf(SHARING_FRIEND), vm.state.value.invitees)
        assertNull(vm.state.value.contents)
        does(vm, ProjectSharingAction.Continue(listOf(SHARING_FRIEND)))
        assertEquals(listOf("preview p1", "preview p1"), sharing.sent)
        assertTrue(spaces.writes.isEmpty())
        vm.close()
    }

    @Test fun `confirm sends the people and the switch and shows the preparing`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        val second = ProjectInvitee("  other@example.com  ", SpaceRole.EDITOR)
        val vm = opened(sharing)
        does(vm, ProjectSharingAction.Continue(listOf(SHARING_FRIEND, second)))
        does(vm, ProjectSharingAction.Confirm)
        assertEquals(
            "start p1 [friend@example.com VIEWER, other@example.com EDITOR] true",
            sharing.sent.last(),
        )
        assertEquals(ProjectSharingPhase.PREPARING, vm.state.value.phase)
        assertEquals(false, vm.state.value.working)
        vm.close()
    }

    @Test fun `the choice of the switch is kept for the next preview and sent`() = runTest(dispatcher) {
        val sharing = FakeSharing().apply { preview = ProjectSharingPreview(null, contents(3)) }
        val vm = previewing(sharing)
        assertEquals(true, vm.state.value.calendarWriteThrough)
        does(vm, ProjectSharingAction.SetCalendarWriteThrough(false))
        does(vm, ProjectSharingAction.Back)
        does(vm, ProjectSharingAction.Continue(listOf(SHARING_FRIEND)))
        assertEquals(false, vm.state.value.calendarWriteThrough)
        does(vm, ProjectSharingAction.Confirm)
        assertEquals("start p1 [friend@example.com VIEWER] false", sharing.sent.last())
        vm.close()
    }

    @Test fun `people that cannot be invited send nothing`() = runTest(dispatcher) {
        val twentyOne = (1..21).map { ProjectInvitee("p$it@example.com", SpaceRole.EDITOR) }
        val tooLong = "a".repeat(250) + "@example.com"
        listOf(
            listOf(SHARING_FRIEND.copy(email = "friend")) to "friend",
            listOf(SHARING_FRIEND, SHARING_FRIEND.copy(email = "a@b")) to "a@b",
            listOf(SHARING_FRIEND.copy(email = " two words@example.com ")) to "two words@example.com",
            listOf(SHARING_FRIEND.copy(email = tooLong)) to tooLong,
            listOf(SHARING_FRIEND.copy(role = SpaceRole.OWNER)) to null,
            emptyList<ProjectInvitee>() to null,
            twentyOne to null,
        ).forEach { (invitees, invalid) ->
            val sharing = FakeSharing()
            val vm = opened(sharing)
            does(vm, ProjectSharingAction.Continue(invitees))
            assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase, invitees.toString())
            assertEquals(invalid, vm.state.value.invalidAddress, invitees.toString())
            assertTrue(sharing.sent.isEmpty(), invitees.toString())
            does(vm, ProjectSharingAction.DismissFailure)
            assertNull(vm.state.value.invalidAddress)
            vm.close()
        }
    }

    @Test fun `a project that cannot be shared says why and offers nothing to confirm`() = runTest(dispatcher) {
        ProjectSharingBlock.entries.forEach { block ->
            val sharing = FakeSharing().apply { preview = ProjectSharingPreview(block, null) }
            val vm = previewing(sharing)
            assertEquals(ProjectSharingPhase.PREVIEW, vm.state.value.phase, block.name)
            assertEquals(block, vm.state.value.blocked, block.name)
            assertNull(vm.state.value.contents, block.name)
            does(vm, ProjectSharingAction.Confirm)
            assertEquals(listOf("preview p1"), sharing.sent, block.name)
            vm.close()
        }
    }

    @Test fun `a project that was shared meanwhile is not started again and says so`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        val vm = previewing(sharing)
        sharing.current = sharingOf(ProjectSharingStatus.SHARED)
        does(vm, ProjectSharingAction.Confirm)
        assertEquals(listOf("preview p1"), sharing.sent)
        assertEquals(ProjectSharingPhase.SHARED, vm.state.value.phase)
        assertEquals(
            ProjectSharingFailure(null, ProjectSharingRefusal.ALREADY_SHARED),
            vm.state.value.writeFailure,
        )
        vm.close()
    }

    @Test fun `a start whose answer got lost shows the preparing without a failure`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        sharing.startStep = {
            sharing.current = sharingOf(ProjectSharingStatus.PREPARING)
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
        val vm = previewing(sharing)
        does(vm, ProjectSharingAction.Confirm)
        assertEquals(ProjectSharingPhase.PREPARING, vm.state.value.phase)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a start that did not arrive tells its failure and keeps the people`() = runTest(dispatcher) {
        listOf(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE) to ProjectSharingFailure(FailureKind.UNAVAILABLE),
            RepositoryResult.Content(ProjectSharingOutcome.Refused(ProjectSharingRefusal.NOT_SHAREABLE)) to
                ProjectSharingFailure(null, ProjectSharingRefusal.NOT_SHAREABLE),
        ).forEach { (answered, failure) ->
            val sharing = FakeSharing().apply { startStep = { answered } }
            val vm = previewing(sharing)
            does(vm, ProjectSharingAction.Confirm)
            assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
            assertEquals(failure, vm.state.value.writeFailure)
            assertEquals(listOf(SHARING_FRIEND), vm.state.value.invitees)
            vm.close()
        }
    }

    @Test fun `the preparing is asked again until it is shared`() = runTest(dispatcher) {
        val sharing = FakeSharing(
            sharingOf(ProjectSharingStatus.PREPARING, progress = ProjectTransferProgress(1, 10)),
        )
        val vm = opened(sharing)
        sharing.current = sharingOf(ProjectSharingStatus.PREPARING, progress = ProjectTransferProgress(5, 10))
        pass(PROJECT_TRANSFER_POLL_MILLIS)
        assertEquals(ProjectTransferProgress(5, 10), vm.state.value.progress)
        sharing.current = sharingOf(ProjectSharingStatus.SHARED)
        pass(PROJECT_TRANSFER_POLL_MILLIS)
        assertEquals(ProjectSharingPhase.SHARED, vm.state.value.phase)
        assertEquals(listOf(SHARING_JANA, SHARING_PETR, SHARING_EVA), vm.state.value.people)
        val reads = sharing.reads
        pass(120_000)
        assertEquals(reads, sharing.reads)
        vm.close()
    }

    @Test fun `the asking slows down while it fails and keeps what is shown`() = runTest(dispatcher) {
        val sharing = FakeSharing(
            sharingOf(ProjectSharingStatus.PREPARING, progress = ProjectTransferProgress(1, 10)),
        )
        val vm = opened(sharing)
        sharing.readFailure = FailureKind.UNAVAILABLE
        var reads = sharing.reads
        listOf(2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L).forEach { wait ->
            pass(wait - 1)
            assertEquals(reads, sharing.reads, "before $wait")
            pass(1)
            reads += 1
            assertEquals(reads, sharing.reads, "after $wait")
        }
        assertEquals(ProjectSharingPhase.PREPARING, vm.state.value.phase)
        assertEquals(ProjectTransferProgress(1, 10), vm.state.value.progress)
        vm.close()
    }

    @Test fun `nothing is asked for again after the screen closes or while nothing moves`() = runTest(dispatcher) {
        listOf(ProjectSharingStatus.PREPARING, ProjectSharingStatus.NONE, ProjectSharingStatus.SHARED)
            .forEach { status ->
                val sharing = FakeSharing(sharingOf(status))
                val vm = opened(sharing)
                if (status == ProjectSharingStatus.PREPARING) vm.close()
                pass(120_000)
                assertEquals(1, sharing.reads, status.name)
                vm.close()
            }
    }

    @Test fun `a failed share keeps the people and they can be taken to the preview again`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        val vm = previewing(sharing)
        does(vm, ProjectSharingAction.Confirm)
        sharing.current = sharingOf(ProjectSharingStatus.FAILED, failed = ProjectTransferDirection.SHARE)
        pass(PROJECT_TRANSFER_POLL_MILLIS)
        assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
        assertEquals(ProjectTransferDirection.SHARE, vm.state.value.failedTransfer)
        assertEquals(listOf(SHARING_FRIEND), vm.state.value.invitees)
        does(vm, ProjectSharingAction.Continue(vm.state.value.invitees))
        assertEquals(ProjectSharingPhase.PREVIEW, vm.state.value.phase)
        does(vm, ProjectSharingAction.Confirm)
        assertEquals(2, sharing.sent.count { it.startsWith("start") })
        vm.close()
    }

    @Test fun `after a failed return the project can be ended again`() = runTest(dispatcher) {
        val sharing = FakeSharing(
            sharingOf(ProjectSharingStatus.FAILED, failed = ProjectTransferDirection.RETURN),
        )
        val vm = opened(sharing)
        val effects = effectsOf(vm)
        does(vm, ProjectSharingAction.End(trash = false))
        assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase)
        sharing.current = sharingOf(ProjectSharingStatus.NONE)
        pass(PROJECT_TRANSFER_POLL_MILLIS)
        assertEquals(listOf<ProjectSharingEffect>(ProjectSharingEffect.SharingEnded), effects)
        vm.close()
    }

    @Test fun `each action is done once by the roles that may do it and by no other`() = runTest(dispatcher) {
        SHARING_SHARED_ACTIONS.forEach { case ->
            SpaceRole.entries.forEach { role ->
                val sharing = shared(role)
                val spaces = FakeSpaces().apply {
                    feedLink = SHARING_ACTIVE_LINK
                    connectedEvents = 2
                    writeThrough = true
                }
                val vm = opened(sharing, spaces)
                does(vm, case.action)
                val written = if (role in case.roles) listOf(case.written) else emptyList()
                assertEquals(written, spaces.writes + sharing.sent, "${case.action} $role")
                vm.close()
            }
        }
    }

    @Test fun `the owner and a person who is not listed are never changed`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = opened(shared(), spaces)
        listOf(
            ProjectSharingAction.ChangeRole("u1", SpaceRole.EDITOR),
            ProjectSharingAction.ChangeRole("u2", SpaceRole.OWNER),
            ProjectSharingAction.ChangeRole("u4", SpaceRole.EDITOR),
            ProjectSharingAction.Remove("u1"),
            ProjectSharingAction.Remove("u4"),
            ProjectSharingAction.HandOver("u1"),
            ProjectSharingAction.HandOver("u9"),
            ProjectSharingAction.Revoke("i9"),
            ProjectSharingAction.Invite("new@example.com", SpaceRole.OWNER),
            ProjectSharingAction.RevokeFeedLink,
            ProjectSharingAction.ReplaceFeedLink,
        ).forEach { does(vm, it) }
        assertTrue(spaces.writes.isEmpty(), spaces.writes.toString())
        does(vm, ProjectSharingAction.Invite("nobody", SpaceRole.EDITOR))
        assertEquals("nobody", vm.state.value.invalidAddress)
        assertTrue(spaces.writes.isEmpty())
        vm.close()
    }

    @Test fun `one action runs at a time and everything is read again after it`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val sharing = shared()
        sharing.endStep = {
            gate.await()
            sharing.current = sharingOf(ProjectSharingStatus.ENDING)
            RepositoryResult.Content(ProjectSharingOutcome.Done(sharing.current))
        }
        val spaces = FakeSpaces()
        val vm = opened(sharing, spaces)
        does(vm, ProjectSharingAction.End(trash = false))
        assertTrue(vm.state.value.working)
        does(vm, ProjectSharingAction.Remove("u3"))
        does(vm, ProjectSharingAction.Retry)
        windowChanged()
        assertTrue(spaces.writes.isEmpty())
        assertEquals(1, sharing.reads)
        gate.complete(Unit)
        runCurrent()
        assertEquals(false, vm.state.value.working)
        assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase)
        vm.close()
    }

    @Test fun `the address of a new link survives a change of the window and goes with the next write`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = opened(shared(), spaces)
            does(vm, ProjectSharingAction.CreateFeedLink)
            val url = "https://s.example/api/calendar/feeds/token1"
            assertEquals(url, vm.state.value.feedLinkUrl)
            windowChanged()
            assertEquals(url, vm.state.value.feedLinkUrl)
            does(vm, ProjectSharingAction.Invite("new@example.com", SpaceRole.EDITOR))
            assertNull(vm.state.value.feedLinkUrl)
            assertTrue(vm.state.value.invitationSent)
            windowChanged()
            assertTrue(vm.state.value.invitationSent)
            does(vm, ProjectSharingAction.Remove("u3"))
            assertEquals(false, vm.state.value.invitationSent)
            vm.close()
        }

    @Test fun `the address of a link another device replaced is not shown any more`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = opened(shared(), spaces)
        does(vm, ProjectSharingAction.CreateFeedLink)
        spaces.feedLink = SpaceFeedLink(active = true, createdAt = "2026-12-21T09:00:00.000Z")
        windowChanged()
        assertNull(vm.state.value.feedLinkUrl)
        assertTrue(vm.state.value.feedLinkActive)
        vm.close()
    }

    @Test fun `a link is made replaced and ended`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = opened(shared(SpaceRole.VIEWER), spaces)
        does(vm, ProjectSharingAction.ReplaceFeedLink)
        does(vm, ProjectSharingAction.CreateFeedLink)
        assertTrue(vm.state.value.feedLinkActive)
        does(vm, ProjectSharingAction.CreateFeedLink)
        does(vm, ProjectSharingAction.ReplaceFeedLink)
        assertEquals("https://s.example/api/calendar/feeds/token2", vm.state.value.feedLinkUrl)
        does(vm, ProjectSharingAction.RevokeFeedLink)
        assertEquals(false, vm.state.value.feedLinkActive)
        assertNull(vm.state.value.feedLinkUrl)
        assertNull(vm.state.value.feedLinkCreatedAt)
        assertEquals(listOf("feedLink s1", "feedLink s1", "revokeFeedLink s1"), spaces.writes)
        vm.close()
    }

    @Test fun `the switch is there for a member who edits and has connected events`() = runTest(dispatcher) {
        listOf(
            Triple(SpaceRole.EDITOR, 1, true),
            Triple(SpaceRole.OWNER, 1, true),
            Triple(SpaceRole.EDITOR, 0, false),
            Triple(SpaceRole.VIEWER, 1, false),
        ).forEach { (role, events, there) ->
            val spaces = FakeSpaces().apply {
                connectedEvents = events
                writeThrough = true
            }
            val vm = opened(shared(role), spaces)
            val label = "$role $events"
            assertEquals(true.takeIf { there }, vm.state.value.calendarWriteThrough, label)
            does(vm, ProjectSharingAction.SetCalendarWriteThrough(false))
            assertEquals(false.takeIf { there }, vm.state.value.calendarWriteThrough, label)
            assertEquals(if (there) listOf("writeThrough s1 false") else emptyList(), spaces.writes, label)
            vm.close()
        }
    }

    @Test fun `a project that is unknown at the first read is an error that a retry reads again`() =
        runTest(dispatcher) {
            val sharing = FakeSharing().apply { readRefusal = ProjectSharingRefusal.NOT_FOUND }
            val vm = opened(sharing)
            val effects = effectsOf(vm)
            assertEquals(ProjectSharingPhase.ERROR, vm.state.value.phase)
            assertEquals(ProjectSharingFailure(null, ProjectSharingRefusal.NOT_FOUND), vm.state.value.failure)
            windowChanged()
            assertTrue(effects.isEmpty())
            sharing.readRefusal = null
            does(vm, ProjectSharingAction.Retry)
            assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a list that failed to load comes back with the next change`() = runTest(dispatcher) {
        val sharing = FakeSharing().apply { readFailure = FailureKind.UNAVAILABLE }
        val vm = opened(sharing)
        assertEquals(ProjectSharingFailure(FailureKind.UNAVAILABLE), vm.state.value.failure)
        sharing.readFailure = null
        windowChanged()
        assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a project that is gone after it was shown ends the screen once`() = runTest(dispatcher) {
        val sharing = shared(SpaceRole.EDITOR)
        val vm = opened(sharing)
        val effects = effectsOf(vm)
        sharing.readRefusal = ProjectSharingRefusal.NOT_FOUND
        windowChanged()
        windowChanged()
        assertEquals(listOf<ProjectSharingEffect>(ProjectSharingEffect.ProjectGone), effects)
    }

    @Test fun `an end of the sharing ends the screen and says where the project went`() = runTest(dispatcher) {
        listOf(
            Triple(true, ProjectSharingStatus.NONE, ProjectSharingEffect.ProjectGone),
            Triple(true, null, ProjectSharingEffect.ProjectGone),
            Triple(false, ProjectSharingStatus.NONE, ProjectSharingEffect.SharingEnded),
        ).forEach { (trash, after, effect) ->
            val sharing = shared()
            val vm = opened(sharing)
            val effects = effectsOf(vm)
            does(vm, ProjectSharingAction.End(trash))
            assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase)
            if (after == null) {
                sharing.readRefusal = ProjectSharingRefusal.NOT_FOUND
            } else {
                sharing.current = sharingOf(after)
            }
            pass(PROJECT_TRANSFER_POLL_MILLIS)
            assertEquals(listOf<ProjectSharingEffect>(effect), effects, "trash $trash after $after")
            vm.close()
        }
    }

    @Test fun `an end that another device started ends the screen as a return`() = runTest(dispatcher) {
        val sharing = FakeSharing(sharingOf(ProjectSharingStatus.ENDING))
        val vm = opened(sharing)
        val effects = effectsOf(vm)
        sharing.current = sharingOf(ProjectSharingStatus.NONE)
        pass(PROJECT_TRANSFER_POLL_MILLIS)
        assertEquals(listOf<ProjectSharingEffect>(ProjectSharingEffect.SharingEnded), effects)
        assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
    }

    @Test fun `an end whose answer got lost tells nothing when it arrived`() = runTest(dispatcher) {
        val sharing = shared()
        sharing.endStep = {
            sharing.current = sharingOf(ProjectSharingStatus.ENDING)
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
        val vm = opened(sharing)
        does(vm, ProjectSharingAction.End(trash = false))
        assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an end that did not arrive keeps the project shared and tells why`() = runTest(dispatcher) {
        val sharing = shared().apply { endStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) } }
        val vm = opened(sharing)
        does(vm, ProjectSharingAction.End(trash = true))
        assertEquals(ProjectSharingPhase.SHARED, vm.state.value.phase)
        assertEquals(ProjectSharingFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an end that went through shows its answer when the read after it fails`() = runTest(dispatcher) {
        val sharing = shared()
        sharing.endStep = {
            sharing.readFailure = FailureKind.UNAVAILABLE
            RepositoryResult.Content(ProjectSharingOutcome.Done(sharingOf(ProjectSharingStatus.ENDING)))
        }
        val vm = opened(sharing)
        does(vm, ProjectSharingAction.End(trash = false))
        assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a write refused while the project moves is told and the state read again`() = runTest(dispatcher) {
        listOf(
            ProjectSharingAction.Invite("new@example.com", SpaceRole.EDITOR),
            ProjectSharingAction.Remove("u3"),
        ).forEach { action ->
            val sharing = shared()
            val spaces = FakeSpaces().apply { refusal = SpaceRefusal.TRANSFER_RUNNING }
            val vm = opened(sharing, spaces)
            sharing.current = sharingOf(ProjectSharingStatus.ENDING)
            does(vm, action)
            assertEquals(
                ProjectSharingFailure(null, ProjectSharingRefusal.TRANSFER_RUNNING),
                vm.state.value.writeFailure,
                action.toString(),
            )
            assertEquals(ProjectSharingPhase.ENDING, vm.state.value.phase, action.toString())
            vm.close()
        }
    }

    @Test fun `a person who was removed meanwhile is no failure`() = runTest(dispatcher) {
        val spaces = FakeSpaces().apply { refusal = SpaceRefusal.NOT_FOUND }
        val sharing = shared()
        val vm = opened(sharing, spaces)
        val reads = sharing.reads
        does(vm, ProjectSharingAction.Remove("u3"))
        assertNull(vm.state.value.writeFailure)
        assertEquals(reads + 1, sharing.reads)
        vm.close()
    }

    @Test fun `too many requests are told without a read`() = runTest(dispatcher) {
        val spaces = FakeSpaces().apply { refusal = SpaceRefusal.RATE_LIMITED }
        val sharing = shared()
        val vm = opened(sharing, spaces)
        does(vm, ProjectSharingAction.Remove("u3"))
        assertEquals(ProjectSharingRefusal.RATE_LIMITED, vm.state.value.writeFailure?.refusal)
        assertEquals(false, vm.state.value.working)
        assertEquals(1, sharing.reads)
        vm.close()
    }

    @Test fun `a write without a connection keeps what is shown and tells the failure`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val sharing = shared()
        val vm = opened(sharing, spaces)
        spaces.failure = FailureKind.UNAVAILABLE
        sharing.readFailure = FailureKind.UNAVAILABLE
        does(vm, ProjectSharingAction.Remove("u3"))
        assertEquals(ProjectSharingPhase.SHARED, vm.state.value.phase)
        assertEquals(listOf(SHARING_JANA, SHARING_PETR, SHARING_EVA), vm.state.value.people)
        assertEquals(ProjectSharingFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        does(vm, ProjectSharingAction.DismissFailure)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `leaving a shared project ends the screen`() = runTest(dispatcher) {
        val spaces = FakeSpaces()
        val vm = opened(shared(SpaceRole.EDITOR), spaces)
        val effects = effectsOf(vm)
        does(vm, ProjectSharingAction.Leave)
        assertEquals(listOf("leave s1"), spaces.writes)
        assertEquals(listOf<ProjectSharingEffect>(ProjectSharingEffect.ProjectGone), effects)
    }

    @Test fun `an end takes the confirmation of the sent invitation with it`() = runTest(dispatcher) {
        val vm = opened(shared())
        does(vm, ProjectSharingAction.Invite("new@example.com", SpaceRole.EDITOR))
        assertTrue(vm.state.value.invitationSent)
        does(vm, ProjectSharingAction.End(trash = false))
        assertEquals(false, vm.state.value.invitationSent)
        vm.close()
    }

    @Test fun `a preview that fails is told over the state read again`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        sharing.previewStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = previewing(sharing)
        assertEquals(ProjectSharingPhase.NONE, vm.state.value.phase)
        assertEquals(ProjectSharingFailure(FailureKind.UNAVAILABLE), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a read that answers after a retry or a close is not published`() = runTest(dispatcher) {
        listOf<(ProjectSharingViewModel) -> Unit>(
            { it.onAction(ProjectSharingAction.Retry) },
            { it.close() },
        ).forEach { end ->
            val sharing = FakeSharing()
            val gate = CompletableDeferred<Unit>()
            var answered = false
            sharing.readStep = {
                withContext(NonCancellable) { gate.await() }
                answered = true
                RepositoryResult.Content(ProjectSharingOutcome.Done(sharingOf(ProjectSharingStatus.PREPARING)))
            }
            val vm = opened(sharing)
            sharing.readStep = null
            end(vm)
            runCurrent()
            val shown = vm.state.value
            gate.complete(Unit)
            runCurrent()
            assertTrue(answered)
            assertEquals(shown, vm.state.value)
            vm.close()
        }
    }

    @Test fun `a start whose read before it fails or throws sends nothing and is told`() = runTest(dispatcher) {
        listOf<Pair<FailureKind?, suspend () -> Nothing?>>(
            FailureKind.UNAVAILABLE to { null },
            null to { error("unexpected") },
        ).forEach { (kind, step) ->
            val sharing = FakeSharing()
            val vm = previewing(sharing)
            sharing.readStep = {
                step()
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            does(vm, ProjectSharingAction.Confirm)
            assertEquals(listOf("preview $PROJECT"), sharing.sent)
            assertEquals(ProjectSharingFailure(kind), vm.state.value.writeFailure)
            assertEquals(listOf(SHARING_FRIEND), vm.state.value.invitees)
            assertEquals(false, vm.state.value.working)
            vm.close()
        }
    }

    @Test fun `an unexpected exception is an error without a kind`() = runTest(dispatcher) {
        val sharing = FakeSharing()
        sharing.readStep = { error("unexpected") }
        val vm = opened(sharing)
        assertEquals(ProjectSharingPhase.ERROR, vm.state.value.phase)
        assertEquals(ProjectSharingFailure(null), vm.state.value.failure)
        vm.close()
    }

    @Test fun `closing ends the read and ignores later actions and clearing the store does the same`() =
        runTest(dispatcher) {
            var cancelled = 0
            val sharing = FakeSharing()
            sharing.readStep = {
                try {
                    awaitCancellation()
                } finally {
                    cancelled += 1
                }
            }
            val vm = opened(sharing)
            vm.close()
            does(vm, ProjectSharingAction.Retry)
            assertEquals(1, cancelled)
            assertEquals(1, sharing.reads)

            val store = ViewModelStore()
            val owned = store.provide {
                ProjectSharingViewModelFactory(sharing, FakeSpaces(), changes).sharingViewModel(PROJECT)
            }
            runCurrent()
            store.clear()
            does(owned, ProjectSharingAction.Retry)
            assertTrue(owned.isClosed)
            assertEquals(2, cancelled)
            assertEquals(2, sharing.reads)
        }

    @Test fun `a new share or end is sent only when no event stands in the way`() = runTest(dispatcher) {
        val obstacles = SHARING_EVENT_OBSTACLES + ProjectTransferObstacle.STORAGE_FULL + null
        val directions = ProjectTransferDirection.entries
        obstacles.forEach { obstacle ->
            directions.forEach { direction ->
                val tries = if (direction == ProjectTransferDirection.SHARE) {
                    listOf(ProjectSharingAction.Continue(listOf(SHARING_FRIEND)) to "preview p1")
                } else {
                    listOf(
                        ProjectSharingAction.End(trash = false) to "end p1 false",
                        ProjectSharingAction.End(trash = true) to "end p1 true",
                    )
                }
                tries.forEach { (action, written) ->
                    val label = "$direction $obstacle $action"
                    val sharing = FakeSharing(sharingFailed(direction, obstacle))
                    val vm = opened(sharing)
                    val blocked = obstacle in SHARING_EVENT_OBSTACLES
                    assertEquals(obstacle, vm.state.value.obstacle, label)
                    assertEquals(if (blocked) SHARING_EVENTS else emptyList(), vm.state.value.obstacleEvents, label)
                    does(vm, action)
                    assertEquals(if (blocked) emptyList() else listOf(written), sharing.sent, label)
                    if (blocked) {
                        sharing.current = sharingFailed(direction, obstacle = null)
                        windowChanged()
                        assertTrue(vm.state.value.obstacleEvents.isEmpty(), label)
                        does(vm, action)
                        assertEquals(listOf(written), sharing.sent, label)
                    }
                    vm.close()
                }
            }
        }
    }

    @Test fun `the state is read again after the waiting changes only while events stand in the way`() =
        runTest(dispatcher) {
            (SHARING_EVENT_OBSTACLES + ProjectTransferObstacle.STORAGE_FULL).forEach { obstacle ->
                val sharing = FakeSharing(sharingFailed(ProjectTransferDirection.SHARE, obstacle))
                val vm = opened(sharing)
                sharing.readAfterChanges.clear()
                windowChanged()
                assertEquals(listOf(obstacle in SHARING_EVENT_OBSTACLES), sharing.readAfterChanges, obstacle.name)
                vm.close()
            }
        }

    @Test fun `a preview blocked by events is read again until it is the ordinary one`() = runTest(dispatcher) {
        listOf(ProjectSharingBlock.EVENTS_NOT_SAVED, ProjectSharingBlock.CALENDAR_SIGN_IN).forEach { block ->
            val sharing = FakeSharing()
            sharing.preview = ProjectSharingPreview(block, contents = null, events = SHARING_EVENTS)
            val vm = previewing(sharing)
            assertEquals(block, vm.state.value.blocked, block.name)
            assertEquals(SHARING_EVENTS, vm.state.value.blockedEvents, block.name)
            does(vm, ProjectSharingAction.Confirm)
            assertEquals(listOf("preview p1"), sharing.sent, block.name)

            sharing.previewStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            windowChanged()
            assertEquals(SHARING_EVENTS, vm.state.value.blockedEvents, block.name)
            assertNull(vm.state.value.writeFailure, block.name)

            sharing.previewStep = null
            sharing.preview = ProjectSharingPreview(blocked = null, contents = contents())
            windowChanged()
            assertNull(vm.state.value.blocked, block.name)
            assertTrue(vm.state.value.blockedEvents.isEmpty(), block.name)
            assertEquals(contents(), vm.state.value.contents, block.name)
            does(vm, ProjectSharingAction.Confirm)
            assertEquals("start p1 [friend@example.com VIEWER] true", sharing.sent.last(), block.name)
            vm.close()
        }
    }

    @Test fun `a start refused for events shows them as the preview would`() = runTest(dispatcher) {
        listOf(
            ProjectTransferObstacle.EVENTS_NOT_SAVED to ProjectSharingBlock.EVENTS_NOT_SAVED,
            ProjectTransferObstacle.CALENDAR_SIGN_IN to ProjectSharingBlock.CALENDAR_SIGN_IN,
        ).forEach { (obstacle, block) ->
            val sharing = FakeSharing()
            sharing.startStep = {
                RepositoryResult.Content(
                    ProjectSharingOutcome.Refused(ProjectSharingRefusal.NOT_SHAREABLE, obstacle, SHARING_EVENTS),
                )
            }
            val vm = previewing(sharing)
            does(vm, ProjectSharingAction.Confirm)
            assertEquals(ProjectSharingPhase.PREVIEW, vm.state.value.phase, block.name)
            assertEquals(block, vm.state.value.blocked, block.name)
            assertEquals(SHARING_EVENTS, vm.state.value.blockedEvents, block.name)
            assertNull(vm.state.value.contents, block.name)
            assertNull(vm.state.value.writeFailure, block.name)
            assertTrue(!vm.state.value.working, block.name)
            vm.close()
        }
    }
}
