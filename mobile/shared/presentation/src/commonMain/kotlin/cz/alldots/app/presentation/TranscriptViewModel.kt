package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.AudioPlayer
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.RecordingStatus
import cz.alldots.app.core.TranscriptActionState
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.TranscriptDetail
import cz.alldots.app.domain.TranscriptRepository
import cz.alldots.app.domain.map
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

private const val PEOPLE_DATABASE = "people"

/**
 * The transcript [transcriptId]: the notes Semp wrote (summary, decisions, action items), the words by speaker with a
 * search, the player that follows them, and the choice of who a voice is. Every change is a request and the transcript
 * is read again after it, so what is shown is what the server holds. A newer read supersedes the one before it.
 * Leaving the screen releases the player. The screen finishes when the window reports Transcripts as switched off
 * ([switchedOff]), so it shows nothing of the app module and asks it for nothing more. In a space ([access]) the state
 * says so, and a member who can only read changes nothing: no speaker is named, no action item is taken up and the
 * project stays. With [projects] the person can give the transcript another project.
 */
// The one ViewModel of the transcript page, a function for each kind of its actions.
@Suppress("TooManyFunctions")
class TranscriptViewModel internal constructor(
    private val transcriptId: String,
    private val transcripts: TranscriptRepository,
    player: AudioPlayer,
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val access: SpaceAccess? = null,
    projects: TranscriptProjects? = null,
    private val choices: ProjectChoices? = null,
) : ScreenViewModel<TranscriptState, TranscriptAction, TranscriptEffect>(
    TranscriptState(inSpace = access != null, readOnly = access?.readOnly?.value == true),
) {
    private var readOnly = access?.readOnly?.value == true
    private var loadJob: Job? = null
    private var detail: TranscriptDetail? = null
    private var audioRequested = false

    /** Whether a refresh was asked for while a change ran; it runs after the change. */
    private var refreshWaits = false
    private val bringing = bringFlow(viewModelScope, choices, { asked -> update { it.copy(bring = asked) } }) { kind ->
        update { it.copy(writeFailure = Failed(kind)) }
    }

    private val playback = TranscriptPlayback(player, { state.value.player }, ::changePlayer)
    private val projectFlow = projects?.let { choices ->
        val host = FlowHost(viewModelScope, { state.value }, ::update, ::emit)
        TranscriptProjectFlow(host, transcriptId, choices.from, choices.catalog, choices.moves) {
            read(showWait = false)
        }
    }

    /** The catalog a space's transcript asks once which of its projects is a shared one. */
    private var catalog: CatalogRepository? = projects?.catalog?.takeIf { access != null }

    /** The ids of the roots of the shared projects, as far as the catalog told. */
    private var sharedRoots: Set<String> = emptySet()

    override val lifelong: (TranscriptState) -> TranscriptState
        get() = { state ->
            val canSet = projectFlow != null && !readOnly && state.phase == TranscriptPhase.CONTENT
            state.copy(
                inSpace = access != null,
                readOnly = readOnly,
                canSetProject = canSet,
                picker = state.picker.takeIf { canSet },
                project = state.project?.let { it.copy(isShared = it.id in sharedRoots) },
            )
        }

    /** Reads which projects are shared roots, the first time there is a transcript to show. */
    private fun markShared() {
        val source = catalog ?: return
        catalog = null
        viewModelScope.launch {
            val result = guarded { source.projects() }
            ensureActive()
            val found = (result as? RepositoryResult.Content)?.value ?: return@launch
            sharedRoots = found.filter { it.isShared }.map { it.id }.toSet()
            update { it }
        }
    }

    init {
        followReadOnly(access) { only ->
            readOnly = only
            update { it }
        }
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                playback.dispose()
            }
        }
        finishWhenSwitchedOff(
            switchedOff,
            module = { AppModuleKey.TRANSCRIPTS.takeIf { state.value.phase == TranscriptPhase.CONTENT } },
            last = TranscriptState(),
            farewell = TranscriptEffect.Close,
        )
        read(showWait = true)
    }

    // One branch for each action of the screen.
    @Suppress("CyclomaticComplexMethod")
    override fun onAction(action: TranscriptAction) {
        if (action.ignoredBy(this, readOnly)) return
        when (action) {
            TranscriptAction.Retry -> read(showWait = true)
            TranscriptAction.Refresh -> read(showWait = state.value.phase != TranscriptPhase.CONTENT)
            is TranscriptAction.SelectTab -> update { it.copy(tab = action.tab) }
            is TranscriptAction.Search -> search(action.query)
            is TranscriptAction.Player -> player(action)
            is TranscriptAction.Speaker -> speaker(action)
            TranscriptAction.ConfirmBring -> bringing?.confirm()
            TranscriptAction.DismissBring -> bringing?.dismiss()
            is TranscriptAction.AddTask -> change(action.itemId) { transcripts.addTask(transcriptId, action.itemId) }
            is TranscriptAction.Follow -> change(action.itemId) { transcripts.note(transcriptId, action.itemId, true) }
            is TranscriptAction.Undo -> undo(action.itemId)
            is TranscriptAction.Project -> if (state.value.canSetProject || action.closes()) {
                projectFlow?.onAction(action)
            }
            TranscriptAction.OpenEvent -> state.value.eventId?.let { emit(TranscriptEffect.OpenEvent(it)) }
            TranscriptAction.DismissFailure -> update { it.copy(writeFailure = null) }
        }
    }

    private fun player(action: TranscriptAction.Player) {
        when (action) {
            is TranscriptAction.Player.Seek -> playback.seek(action.seconds)
            TranscriptAction.Player.TogglePlay -> playback.toggle()
            TranscriptAction.Player.CycleRate -> playback.cycleRate()
        }
    }

    private fun speaker(action: TranscriptAction.Speaker) {
        when (action) {
            is TranscriptAction.Speaker.OpenMenu -> openSpeakerMenu(action.speaker)
            TranscriptAction.Speaker.CloseMenu -> update {
                it.copy(
                    speakerMenu = null,
                    candidates = emptyList(),
                    ownCandidates = emptyList(),
                    candidatesLoading = false,
                )
            }
            is TranscriptAction.Speaker.Assign -> assign(action.personId)
            is TranscriptAction.Speaker.SearchOwnPeople -> searchOwnPeople(action.text)
        }
    }

    private fun search(query: String) {
        update { it.copy(query = query) }
        detail?.let { found -> update { it.withSegments(found) } }
    }

    private fun changePlayer(step: (TranscriptPlayer) -> TranscriptPlayer) {
        if (isClosed) return
        update { current ->
            val moved = current.copy(player = step(current.player))
            detail?.let { moved.withSegments(it) } ?: moved
        }
    }

    /** Reads the transcript, after the change that runs: a read supersedes what runs, which would cut it short. */
    private fun read(showWait: Boolean) {
        if (state.value.working) {
            refreshWaits = true
            return
        }
        loadJob?.cancel()
        update { if (showWait) TranscriptState(tab = it.tab, query = it.query) else it.copy(refreshing = true) }
        loadJob = viewModelScope.launch {
            val result = answer { transcripts.detail(transcriptId) }
            ensureActive()
            when (result) {
                is Answer.Done -> if (!finishIfSwitchedOff(AppModuleKey.TRANSCRIPTS)) show(result.value)
                is Answer.Rejected -> when {
                    result.kind == FailureKind.NOT_FOUND &&
                        finishIfSwitchedOff(AppModuleKey.TRANSCRIPTS, sinceOpening = true) -> Unit
                    else -> update {
                        if (it.phase == TranscriptPhase.CONTENT) {
                            it.copy(refreshing = false)
                        } else {
                            TranscriptState(TranscriptPhase.ERROR, result.kind)
                        }
                    }
                }
            }
        }
    }

    private suspend fun show(found: TranscriptDetail) {
        detail = found
        update { found.toState(it) }
        markShared()
        val blob = found.blobId
        if (audioRequested || blob == null || found.status != RecordingStatus.DONE) return
        audioRequested = true
        when (val source = answer { transcripts.playback(blob) }) {
            is Answer.Done -> playback.load(source.value)
            is Answer.Rejected -> playback.unavailable()
        }
    }

    private fun openSpeakerMenu(speaker: String) {
        ownSearch?.cancel()
        ownRevision += 1
        val revision = ownRevision
        update {
            val emptied = it.copy(candidates = emptyList(), ownCandidates = emptyList())
            emptied.copy(speakerMenu = speaker, candidatesLoading = true)
        }
        viewModelScope.launch {
            val result = answer { transcripts.candidates(transcriptId) }
                .let { found -> withOwnPeople(found) }
            ensureActive()
            update { current ->
                if (current.speakerMenu != speaker) {
                    current
                } else {
                    when (result) {
                        is Answer.Done -> current.copy(
                            candidates = result.value.first.toRows(speaker),
                            ownCandidates = if (revision == ownRevision) result.value.second else current.ownCandidates,
                            candidatesLoading = false,
                        )
                        is Answer.Rejected -> current.copy(
                            speakerMenu = null,
                            candidatesLoading = false,
                            writeFailure = Failed(result.kind),
                        )
                    }
                }
            }
        }
    }

    /** [found] with the person's own people, which fails as a whole when they cannot be listed at all. */
    private suspend fun <T> withOwnPeople(found: Answer<T>): Answer<Pair<T, List<TranscriptCandidateRow>>> =
        when (found) {
            is Answer.Rejected -> found
            is Answer.Done -> answer { ownPeople("").map { found.value to it } }
        }

    private fun assign(personId: String?) {
        val speaker = state.value.speakerMenu ?: return
        val own = state.value.ownCandidates.firstOrNull { it.personId == personId }
        update {
            val emptied = it.copy(candidates = emptyList(), ownCandidates = emptyList())
            emptied.copy(speakerMenu = null, candidatesLoading = false)
        }
        if (own == null) {
            change(itemId = null) { transcripts.assignSpeaker(transcriptId, speaker, personId) }
        } else {
            bring(speaker, own)
        }
    }

    /** Asks before the person's own person is brought in; the voice is in the transcript, so nothing is for them only. */
    private fun bring(speaker: String, person: TranscriptCandidateRow) {
        val spaceId = choices?.own?.spaceId ?: return
        bringing?.ask(
            BringRequest(
                itemId = person.personId,
                name = person.name,
                kind = BringKind.PERSON,
                spaceId = spaceId,
                // Not a [change], which is dropped while another one runs: the question is told what came of it.
                link = { copy ->
                    val assigned = transcripts.assignSpeaker(transcriptId, speaker, copy.itemId)
                    if (assigned is RepositoryResult.Content && !isClosed) read(showWait = false)
                    assigned
                },
            ),
        )
    }

    /** The current search of the person's own people. */
    private var ownSearch: kotlinx.coroutines.Job? = null
    private var ownRevision = 0

    private fun searchOwnPeople(query: String) {
        val speaker = state.value.speakerMenu ?: return
        ownRevision += 1
        ownSearch?.cancel()
        ownSearch = viewModelScope.launch {
            val people = ownPeople(query)
            ensureActive()
            update {
                if (it.speakerMenu != speaker) it else when (people) {
                    is RepositoryResult.Content -> it.copy(ownCandidates = people.value, writeFailure = null)
                    is RepositoryResult.Failure -> it.copy(writeFailure = Failed(people.kind))
                }
            }
        }
    }

    private suspend fun ownPeople(query: String): RepositoryResult<List<TranscriptCandidateRow>> {
        val source = choices?.copies
        val spaceId = choices?.own?.spaceId
        if (source == null || spaceId == null || readOnly) return RepositoryResult.Content(emptyList())
        return source.own(spaceId, PEOPLE_DATABASE, query).map { rows ->
            rows.map { TranscriptCandidateRow(it.id, it.title, current = false) }
        }
    }

    /** Takes back what was done to an action item: the task of an added one, the following of a followed one. */
    private fun undo(itemId: Int) {
        val row = state.value.actionItems.firstOrNull { it.id == itemId } ?: return
        when (row.state) {
            TranscriptActionState.ADDED -> change(itemId) { transcripts.removeTask(transcriptId, itemId) }
            TranscriptActionState.NOTED -> change(itemId) { transcripts.note(transcriptId, itemId, false) }
            TranscriptActionState.OPEN, TranscriptActionState.DISMISSED -> Unit
        }
    }

    /** Runs a change, then reads the transcript again; one that fails leaves it as it was and says why. */
    private fun change(itemId: Int?, call: suspend () -> RepositoryResult<Unit>) {
        if (state.value.working || state.value.phase != TranscriptPhase.CONTENT) return
        update { current ->
            current.copy(
                working = true,
                writeFailure = null,
                actionItems = current.actionItems.map { if (it.id == itemId) it.copy(busy = true) else it },
            )
        }
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            val result = answer { call() }
            ensureActive()
            when (result) {
                is Answer.Rejected -> update { it.copy(working = false, writeFailure = Failed(result.kind)).idle() }
                is Answer.Done -> {
                    val fresh = answer { transcripts.detail(transcriptId) }
                    ensureActive()
                    when (fresh) {
                        is Answer.Done -> {
                            detail = fresh.value
                            markShared()
                            update { fresh.value.toState(it.idle()).copy(working = false) }
                        }
                        is Answer.Rejected ->
                            update { it.copy(working = false, writeFailure = Failed(fresh.kind)).idle() }
                    }
                }
            }
            if (refreshWaits) {
                refreshWaits = false
                read(showWait = false)
            }
        }
    }
}

private fun TranscriptState.idle(): TranscriptState =
    copy(refreshing = false, actionItems = actionItems.map { it.copy(busy = false) })

/** Whether a transcript [screen] drops this action: it is closed, or the member can only read and the action changes. */
private fun TranscriptAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && writes())

private fun TranscriptAction.Project.closes(): Boolean =
    this == TranscriptAction.Project.ClosePicker || this == TranscriptAction.Project.DismissMove

private fun TranscriptAction.writes(): Boolean = when (this) {
    is TranscriptAction.Speaker.OpenMenu, is TranscriptAction.Speaker.Assign,
    is TranscriptAction.AddTask, is TranscriptAction.Follow, is TranscriptAction.Undo,
    -> true
    is TranscriptAction.Project -> !closes()
    TranscriptAction.Retry, TranscriptAction.Refresh, is TranscriptAction.SelectTab, is TranscriptAction.Search,
    is TranscriptAction.Player, TranscriptAction.Speaker.CloseMenu, is TranscriptAction.Speaker.SearchOwnPeople,
    TranscriptAction.OpenEvent,
    TranscriptAction.DismissFailure, TranscriptAction.ConfirmBring, TranscriptAction.DismissBring,
    -> false
}
