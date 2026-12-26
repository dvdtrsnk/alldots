package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.InviteeCheck
import cz.alldots.app.domain.ProjectSharing
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.ProjectSharingPreview
import cz.alldots.app.domain.ProjectSharingRepository
import cz.alldots.app.domain.ProjectStart
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.StartProjectSharing
import cz.alldots.app.domain.checkInvitees
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlin.math.min

/** How long after an answer the state of a project being moved is asked again. */
internal const val PROJECT_TRANSFER_POLL_MILLIS = 2_000L

private const val SLOWEST_POLL_MILLIS = 30_000L
private const val MAX_POLL_DOUBLINGS = 4

/** The phases in which what is shown may be read again after a write of the window. */
private val QUIET_PHASES =
    setOf(ProjectSharingPhase.NONE, ProjectSharingPhase.SHARED, ProjectSharingPhase.ERROR)

private val TRANSFER_PHASES = setOf(ProjectSharingPhase.PREPARING, ProjectSharingPhase.ENDING)

/**
 * The sharing of one project: who it is shared with, what sharing it would do, and the end of the sharing. Nothing is
 * sent before [ProjectSharingAction.Confirm] but reads. While the project is being moved the state is asked for again
 * and again, as no frame of the sync socket carries the progress. One action runs at a time and everything is read
 * again after it. The screen ends on its own when a sharing it shows as ending is over, after the person's own end, or
 * when they have the project no more.
 */
@Suppress("TooManyFunctions") // The one owner of the screen's state: how it reads and what each action does.
class ProjectSharingViewModel internal constructor(
    private val projectId: String,
    private val sharing: ProjectSharingRepository,
    private val spaces: SpacesRepository,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<ProjectSharingState, ProjectSharingAction, ProjectSharingEffect>(ProjectSharingState()) {
    private val reader = ProjectSharingReader(projectId, sharing, spaces)
    private val startSharing = StartProjectSharing(sharing)

    /** The read, the poll or the action that runs. */
    private var job: Job? = null

    /** The shared project the asked one is a part of, which an end names. */
    private var rootProjectId = projectId

    /** Whether a read showed the project once: after that a project the server does not know is gone. */
    private var shown = false

    /** What the person's own end asked for, from the moment it went through: `true` for the trash. */
    private var endsToTrash: Boolean? = null

    /** The choice of the calendar switch made in a preview, which the next preview keeps. */
    private var writeThroughChoice: Boolean? = null

    init {
        reloadOnChanges(changes) { readQuietly() }
        load()
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: ProjectSharingAction) {
        if (isClosed) return
        val current = state.value
        if (action == ProjectSharingAction.DismissFailure) {
            update { it.copy(writeFailure = null, invalidAddress = null) }
        } else if (!current.working) {
            when (action) {
                ProjectSharingAction.Retry -> load()
                is ProjectSharingAction.Continue ->
                    if (current.phase == ProjectSharingPhase.NONE && !current.hasEventsInTheWay) {
                        continueWith(action.invitees)
                    }
                ProjectSharingAction.Back -> if (current.phase == ProjectSharingPhase.PREVIEW) back()
                ProjectSharingAction.Confirm ->
                    if (current.phase == ProjectSharingPhase.PREVIEW && current.contents != null) {
                        act { confirm() }
                    }
                is ProjectSharingAction.SetCalendarWriteThrough -> setWriteThrough(action.on, current)
                ProjectSharingAction.CreateFeedLink,
                ProjectSharingAction.ReplaceFeedLink,
                ProjectSharingAction.RevokeFeedLink,
                ProjectSharingAction.Leave,
                is ProjectSharingAction.Invite,
                is ProjectSharingAction.Revoke,
                is ProjectSharingAction.ChangeRole,
                is ProjectSharingAction.Remove,
                is ProjectSharingAction.HandOver,
                is ProjectSharingAction.End,
                -> if (current.phase == ProjectSharingPhase.SHARED) onShared(action, current)
                ProjectSharingAction.DismissFailure -> Unit
            }
        }
    }

    /** What any member does with a shared project. */
    private fun onShared(action: ProjectSharingAction, current: ProjectSharingState) {
        val space = current.spaceId ?: return
        when (action) {
            ProjectSharingAction.CreateFeedLink -> if (!current.feedLinkActive) makeFeedLink(space)
            ProjectSharingAction.ReplaceFeedLink -> if (current.feedLinkActive) makeFeedLink(space)
            ProjectSharingAction.RevokeFeedLink -> if (current.feedLinkActive) {
                act {
                    write({ spaces.revokeFeedLink(space) }) {
                        copy(feedLinkActive = false, feedLinkCreatedAt = null)
                    }
                }
            }
            ProjectSharingAction.Leave -> if (current.role != SpaceRole.OWNER) act { leave(space) }
            is ProjectSharingAction.Invite,
            is ProjectSharingAction.Revoke,
            is ProjectSharingAction.ChangeRole,
            is ProjectSharingAction.Remove,
            is ProjectSharingAction.HandOver,
            is ProjectSharingAction.End,
            -> if (current.role == SpaceRole.OWNER) onOwner(action, current, space)
            ProjectSharingAction.Retry,
            is ProjectSharingAction.Continue,
            ProjectSharingAction.Back,
            ProjectSharingAction.Confirm,
            is ProjectSharingAction.SetCalendarWriteThrough,
            ProjectSharingAction.DismissFailure,
            -> Unit
        }
    }

    /** What only the owner does; an action about the owner or about a row that is not shown is ignored. */
    private fun onOwner(action: ProjectSharingAction, current: ProjectSharingState, space: String) {
        when (action) {
            is ProjectSharingAction.Invite -> invite(action.email.trim(), action.role, space)
            is ProjectSharingAction.Revoke -> if (current.invitations.any { it.id == action.invitationId }) {
                act { writeRow { spaces.revoke(space, action.invitationId) } }
            }
            is ProjectSharingAction.ChangeRole ->
                if (action.role != SpaceRole.OWNER && current.manages(action.userId)) {
                    act { writeRow { spaces.changeRole(space, action.userId, action.role) } }
                }
            is ProjectSharingAction.Remove -> if (current.manages(action.userId)) {
                act { writeRow { spaces.remove(space, action.userId) } }
            }
            is ProjectSharingAction.HandOver -> if (current.manages(action.userId)) {
                act { writeRow { spaces.transferOwnership(space, action.userId) } }
            }
            is ProjectSharingAction.End -> if (!current.hasEventsInTheWay) act { end(action.trash) }
            ProjectSharingAction.Retry,
            is ProjectSharingAction.Continue,
            ProjectSharingAction.Back,
            ProjectSharingAction.Confirm,
            is ProjectSharingAction.SetCalendarWriteThrough,
            ProjectSharingAction.CreateFeedLink,
            ProjectSharingAction.ReplaceFeedLink,
            ProjectSharingAction.RevokeFeedLink,
            ProjectSharingAction.Leave,
            ProjectSharingAction.DismissFailure,
            -> Unit
        }
    }

    private fun load() {
        job?.cancel()
        update { ProjectSharingState() }
        job = viewModelScope.launch {
            val read = reader.read()
            ensureActive()
            when {
                read is ProjectSharingRead.Done -> show(read)
                read is ProjectSharingRead.Gone && shown -> gone()
                else -> update {
                    ProjectSharingState(
                        phase = ProjectSharingPhase.ERROR,
                        failure = (read as? ProjectSharingRead.Failed)?.failure
                            ?: ProjectSharingFailure(null, ProjectSharingRefusal.NOT_FOUND),
                    )
                }
            }
            follow()
        }
    }

    /** Reads again without leaving what is shown, which stays until the answer; a failure is not shown. */
    private fun readQuietly() {
        val current = state.value
        val blockedPreview =
            current.phase == ProjectSharingPhase.PREVIEW && current.blockedEvents.isNotEmpty()
        when {
            current.working -> Unit
            blockedPreview -> previewQuietly()
            current.phase in QUIET_PHASES -> {
                job?.cancel()
                job = viewModelScope.launch {
                    // A changed event must have reached the server, else the state names the old list again.
                    val read = reader.read(afterChanges = current.hasEventsInTheWay)
                    ensureActive()
                    if (read is ProjectSharingRead.Done) show(read)
                    if (read is ProjectSharingRead.Gone && shown) gone()
                    follow()
                }
            }
        }
    }

    /** Reads a preview blocked by events again behind the one shown; a failure and a refusal leave it. */
    private fun previewQuietly() {
        job?.cancel()
        job = viewModelScope.launch {
            val asked = sharingAnswer { sharing.preview(projectId) }
            ensureActive()
            if (asked is SharingAnswer.Done) showPreview(asked.value)
        }
    }

    /** Asks for the state again for as long as the project is being moved, more slowly while the asking fails. */
    private suspend fun follow() {
        var failures = 0
        while (state.value.phase in TRANSFER_PHASES) {
            delay(min(PROJECT_TRANSFER_POLL_MILLIS shl min(failures, MAX_POLL_DOUBLINGS), SLOWEST_POLL_MILLIS))
            val read = reader.read()
            currentCoroutineContext().ensureActive()
            failures = if (read is ProjectSharingRead.Failed) failures + 1 else 0
            if (read is ProjectSharingRead.Done) show(read)
            if (read is ProjectSharingRead.Gone) gone()
        }
    }

    /**
     * Shows what [read] says, keeping what is the person's own. A project that comes back from its shared form ends the
     * screen: with [ProjectSharingEffect.ProjectGone] when the person's own end asked for the trash.
     */
    private fun show(read: ProjectSharingRead.Done) {
        val next = read.state
        rootProjectId = read.rootProjectId
        shown = true
        val ends = state.value.phase == ProjectSharingPhase.ENDING || endsToTrash != null
        if (next.phase == ProjectSharingPhase.NONE && ends) {
            if (endsToTrash == true) {
                gone()
            } else {
                finish(state.value.showing(next).copy(working = false), ProjectSharingEffect.SharingEnded)
            }
        } else {
            // A return that failed leaves the project shared, and the person may end it again.
            if (next.phase == ProjectSharingPhase.SHARED) endsToTrash = null
            update { it.showing(next) }
        }
    }

    private fun gone() {
        finish(ProjectSharingState(), ProjectSharingEffect.ProjectGone)
    }

    private fun continueWith(invitees: List<ProjectInvitee>) {
        val trimmed = invitees.map { it.copy(email = it.email.trim()) }
        when (val checked = checkInvitees(trimmed)) {
            InviteeCheck.Unusable -> Unit
            is InviteeCheck.InvalidAddress -> update { it.copy(invalidAddress = checked.address) }
            InviteeCheck.Accepted -> {
                update { it.copy(invitees = trimmed) }
                act { preview() }
            }
        }
    }

    private fun back() {
        update {
            it.copy(
                phase = ProjectSharingPhase.NONE,
                contents = null,
                blocked = null,
                blockedEvents = emptyList(),
                calendarWriteThrough = null,
            )
        }
        readQuietly()
    }

    /** In the preview the switch is a choice of the person's own try; shared, it is sent. */
    private fun setWriteThrough(on: Boolean, current: ProjectSharingState) {
        val space = current.spaceId
        when {
            current.calendarWriteThrough == null -> Unit
            current.phase == ProjectSharingPhase.PREVIEW -> {
                writeThroughChoice = on
                update { it.copy(calendarWriteThrough = on) }
            }
            current.phase == ProjectSharingPhase.SHARED && space != null ->
                act { write({ spaces.setWriteThrough(space, on) }) { copy(calendarWriteThrough = it.writeThrough) } }
        }
    }

    private fun invite(email: String, role: SpaceRole, space: String) {
        when (val checked = checkInvitees(listOf(ProjectInvitee(email, role)))) {
            InviteeCheck.Unusable -> Unit
            is InviteeCheck.InvalidAddress -> update { it.copy(invalidAddress = checked.address) }
            InviteeCheck.Accepted ->
                act { write({ spaces.invite(space, email, role) }) { copy(invitationSent = true) } }
        }
    }

    private fun makeFeedLink(space: String) {
        act {
            write({ spaces.replaceFeedLink(space) }) {
                copy(feedLinkActive = true, feedLinkCreatedAt = it.createdAt, feedLinkUrl = it.url)
            }
        }
    }

    /** Runs an action, one at a time: it ends the read or the poll that runs and is followed by a new one. */
    private fun act(action: suspend () -> Unit) {
        job?.cancel()
        update { it.copy(working = true, writeFailure = null, invalidAddress = null) }
        job = viewModelScope.launch {
            action()
            follow()
        }
    }

    private suspend fun preview() {
        val asked = sharingAnswer { sharing.preview(projectId) }
        currentCoroutineContext().ensureActive()
        when (asked) {
            is SharingAnswer.Failed -> failed(asked.failure)
            is SharingAnswer.Done -> showPreview(asked.value)
        }
    }

    private fun showPreview(preview: ProjectSharingPreview) {
        val contents = preview.contents.takeIf { preview.blocked == null }
        val connected = contents != null && contents.connectedCalendarEvents > 0
        update {
            it.copy(
                phase = ProjectSharingPhase.PREVIEW,
                blocked = preview.blocked,
                blockedEvents = preview.events,
                contents = contents,
                calendarWriteThrough = if (connected) writeThroughChoice ?: true else null,
                working = false,
            )
        }
    }

    /** Shares the project if it is still not shared; else what it is by now is shown and told. */
    private suspend fun confirm() {
        val current = state.value
        val tried = answer {
            RepositoryResult.Content(
                startSharing(projectId, current.invitees, current.calendarWriteThrough ?: true),
            )
        }
        currentCoroutineContext().ensureActive()
        when (tried) {
            is Answer.Rejected -> failed(ProjectSharingFailure(tried.kind))
            is Answer.Done -> started(tried.value)
        }
    }

    private suspend fun started(attempt: ProjectStart) {
        when (attempt) {
            is ProjectStart.NotSent -> when (val asked = sharingAnswer { attempt.read }) {
                is SharingAnswer.Failed -> failed(asked.failure)
                is SharingAnswer.Done ->
                    showAnswer(asked.value, ProjectSharingFailure(null, ProjectSharingRefusal.ALREADY_SHARED))
            }
            is ProjectStart.Sent -> attempt.answer.refusedForEvents()?.let(::showPreview) ?: sent(attempt)
        }
    }

    private suspend fun sent(attempt: ProjectStart.Sent) {
        when (val answered = sharingAnswer { attempt.answer }) {
            is SharingAnswer.Done -> showAnswer(answered.value, null)
            is SharingAnswer.Failed ->
                lostOr(answered.failure, setOf(ProjectSharingPhase.PREPARING, ProjectSharingPhase.SHARED)) { }
        }
    }

    private suspend fun end(trash: Boolean) {
        val answered = sharingAnswer { sharing.end(rootProjectId, trash) }
        currentCoroutineContext().ensureActive()
        when (answered) {
            is SharingAnswer.Done -> {
                endsToTrash = trash
                update { it.withoutConfirmations() }
                val read = reader.read()
                currentCoroutineContext().ensureActive()
                // The end went through, so what its own answer says stands for a read that failed.
                if (read is ProjectSharingRead.Failed) showAnswer(answered.value, null) else afterAction(read, null)
            }
            is SharingAnswer.Failed ->
                lostOr(answered.failure, setOf(ProjectSharingPhase.ENDING, ProjectSharingPhase.NONE)) {
                    endsToTrash = trash
                    update { it.withoutConfirmations() }
                }
        }
    }

    /**
     * A start or an end that got no answer may have arrived all the same: when the read shows one of [arrived],
     * [onArrived] runs and nothing is told; else [failure] is.
     */
    private suspend fun lostOr(
        failure: ProjectSharingFailure,
        arrived: Set<ProjectSharingPhase>,
        onArrived: () -> Unit,
    ) {
        if (failure.kind != FailureKind.UNAVAILABLE) {
            failed(failure)
            return
        }
        val read = reader.read()
        currentCoroutineContext().ensureActive()
        val there = read is ProjectSharingRead.Done && read.state.phase in arrived
        if (there) onArrived()
        afterAction(read, failure.takeUnless { there })
    }

    private suspend fun showAnswer(answer: ProjectSharing, failure: ProjectSharingFailure?) {
        val read = reader.show(answer)
        currentCoroutineContext().ensureActive()
        afterAction(read, failure)
    }

    private suspend fun leave(space: String) {
        val left = memberAnswer { spaces.leave(space) }
        currentCoroutineContext().ensureActive()
        when (left) {
            is SharingAnswer.Done -> gone()
            is SharingAnswer.Failed -> failed(left.failure)
        }
    }

    private suspend fun <T> write(
        call: suspend () -> RepositoryResult<SpaceOutcome<T>>,
        done: ProjectSharingState.(T) -> ProjectSharingState,
    ) {
        val written = memberAnswer(call)
        currentCoroutineContext().ensureActive()
        when (written) {
            is SharingAnswer.Done -> succeeded { it.done(written.value) }
            is SharingAnswer.Failed -> failed(written.failure)
        }
    }

    /** A write that names a row: a row the server does not have any more is no failure, the read shows it. */
    private suspend fun writeRow(call: suspend () -> RepositoryResult<SpaceOutcome<Unit>>) {
        val written = memberAnswer(call)
        currentCoroutineContext().ensureActive()
        val failure = (written as? SharingAnswer.Failed)?.failure
        if (failure == null || failure.refusal == ProjectSharingRefusal.NOT_FOUND) succeeded() else failed(failure)
    }

    /**
     * The address and the confirmation of the write before go, [done] applies what this one is known to have done, and
     * everything is read again.
     */
    private suspend fun succeeded(done: (ProjectSharingState) -> ProjectSharingState = { it }) {
        update { done(it.withoutConfirmations()) }
        val read = reader.read()
        currentCoroutineContext().ensureActive()
        afterAction(read, null)
    }

    private suspend fun failed(failure: ProjectSharingFailure) {
        val told = failure.refusal == ProjectSharingRefusal.RATE_LIMITED ||
            failure.refusal == ProjectSharingRefusal.VALIDATION_FAILED
        if (told) {
            update { it.copy(working = false, writeFailure = failure) }
        } else {
            val read = reader.read()
            currentCoroutineContext().ensureActive()
            afterAction(read, failure)
        }
    }

    /**
     * What the read after an action shows, with the [failure] of the action over it; a read that fails as well leaves
     * what was shown and tells the failure.
     */
    private fun afterAction(read: ProjectSharingRead, failure: ProjectSharingFailure?) {
        when (read) {
            ProjectSharingRead.Gone -> gone()
            is ProjectSharingRead.Failed -> update {
                it.copy(working = false, writeFailure = failure ?: read.failure)
            }
            is ProjectSharingRead.Done -> {
                show(read)
                if (!isClosed) update { it.copy(working = false, writeFailure = failure) }
            }
        }
    }
}

/** A start refused for events, as the preview that says the same; `null` for every other answer. */
private fun RepositoryResult<ProjectSharingOutcome<ProjectSharing>>.refusedForEvents(): ProjectSharingPreview? {
    val refused = (this as? RepositoryResult.Content)?.value as? ProjectSharingOutcome.Refused
    val block = when (refused?.obstacle) {
        ProjectTransferObstacle.EVENTS_NOT_SAVED -> ProjectSharingBlock.EVENTS_NOT_SAVED
        ProjectTransferObstacle.CALENDAR_SIGN_IN -> ProjectSharingBlock.CALENDAR_SIGN_IN
        ProjectTransferObstacle.STORAGE_FULL, null -> null
    }
    return block?.let { ProjectSharingPreview(it, contents = null, events = refused?.events.orEmpty()) }
}

/** What a write made before is gone with the next one: the address of a new link and the sent invitation. */
private fun ProjectSharingState.withoutConfirmations() = copy(feedLinkUrl = null, invitationSent = false)

/** Whether [userId] is a person the owner may change: a listed one other than the owner. */
private fun ProjectSharingState.manages(userId: String): Boolean =
    people.any { it.userId == userId && it.role != SpaceRole.OWNER }

/**
 * What [read] says, with what is the person's own kept: the people of their try, the running action and its failure,
 * the confirmation of an invitation, and the address of the link they made while that link is still the active one.
 */
private fun ProjectSharingState.showing(read: ProjectSharingState): ProjectSharingState {
    val sameLink = read.feedLinkActive && read.feedLinkCreatedAt == feedLinkCreatedAt
    return read.copy(
        invitees = invitees,
        invalidAddress = invalidAddress,
        working = working,
        writeFailure = writeFailure,
        invitationSent = invitationSent,
        feedLinkUrl = feedLinkUrl.takeIf { sameLink },
    )
}
