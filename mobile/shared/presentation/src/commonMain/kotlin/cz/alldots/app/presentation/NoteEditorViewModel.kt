package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalRepository
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.note.NotePageRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/**
 * One note: a page of an item, the page of a Journal period, or Markdown its owner keeps. Every edit is applied by
 * the document rules of the domain, shown at once and written after a pause in typing (see [NotePageStore]). When
 * [pageChanges] names the item of the page shown, the page is read again quietly, unless a change waits to be
 * written. It is also read again on every [itemChanges]: the sync socket raises them after it reconnects, when it
 * missed the frames of the time the window was in the background, and a Journal period without a page yet learns
 * so of the page another device created for it. A note kept as text shows the Markdown its owner hands it
 * ([NoteEditorAction.ShowText]) in place, unless a change of its own has not reached the owner yet.
 *
 * A page of an item that is read and answered not found while an app module that owns databases was switched off since
 * the screen opened ([switchedOff]) ends the screen, as the server hides the page of an item an app module owns: the
 * state goes back to its start, so nothing of the page and no error is shown, [NoteEditorEffect.Close] is sent once,
 * and the ViewModel closes. A page has no app module of its own to name, so the switch is the evidence: a page that is
 * not found with no such app module switched off since it opened was deleted, and stays as it was. Only a page does: a
 * Journal period or a text its owner keeps is not an item an app module can close.
 *
 * A page of a shared space is checked for a shared record ([sharedRecord]) when it opens and with each read: it is
 * read-only until a check succeeds, and a check that fails shows a problem, which the next that succeeds takes away.
 */
class NoteEditorViewModel internal constructor(
    source: NoteEditorSource,
    pages: NotePageRepository,
    journal: JournalRepository,
    settings: NoteEditorSettings,
    pageChanges: Flow<String> = emptyFlow(),
    itemChanges: Flow<Unit> = emptyFlow(),
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    undo: NoteUndo? = null,
    access: SpaceAccess? = null,
    private val sharedRecord: (suspend (String) -> RepositoryResult<Boolean>)? = null,
    private val changeMarks: SempChangeMarks? = null,
) : ScreenViewModel<NoteEditorState, NoteEditorAction, NoteEditorEffect>(
    NoteEditorState(
        readOnly = access?.readOnly?.value == true || (source is NoteEditorSource.Page && sharedRecord != null),
    ),
) {
    private val pageId = (source as? NoteEditorSource.Page)?.itemId
    private var roleReadOnly = access?.readOnly?.value == true
    private var recordReadOnly = pageId != null && sharedRecord != null
    private val readOnly get() = roleReadOnly || recordReadOnly
    private var recordJob: Job? = null

    /** What the last check for a shared record raised when it failed; `null` when nothing of it is shown. */
    private var checkProblem: CheckProblem? = null
    private var found: FoundMarks? = null
    private var lastId = 0
    private val newId: () -> String = { "note-${++lastId}" }
    private val host = FlowHost<NoteEditorState, NoteEditorEffect>(
        viewModelScope,
        { state.value },
        ::updatePage,
        { emit(it) },
    )
    private val repositories = NoteRepositories(pages, journal)
    private val store = NotePageStore(
        host,
        source,
        repositories,
        newId,
        settings,
        gone = {
            val leaves = anAppModuleWentOffSinceOpening()
            if (leaves) finish(NoteEditorState(), NoteEditorEffect.Close)
            leaves
        },
        undo,
    )
    private val history = NoteHistory(settings.undoPauseMillis, settings.elapsedMillis)
    private val subpages = NoteSubpageFlow(host, store, pages, newId, undo)

    init {
        followChangeMarks()
        followReadOnly(access) { only ->
            roleReadOnly = only
            update { it }
        }
        followSwitchedOff(switchedOff)
        checkRecord()
        store.load()
        // A page the server holds a newer version of is read again in place, unless a change waits to be written.
        viewModelScope.launch {
            pageChanges.collect { itemId ->
                if (itemId == store.itemId) {
                    checkRecord()
                    store.reread()
                }
            }
        }
        // Also after a reconnect (which raises every topic) and for a Journal period whose page another device made.
        // A page that could not be reached when the note opened is read as if it opened now.
        viewModelScope.launch {
            itemChanges.collect {
                checkRecord()
                if (state.value.failure == FailureKind.UNAVAILABLE) store.load() else store.reread()
            }
        }
    }

    override val lifelong: (NoteEditorState) -> NoteEditorState
        get() = { state -> state.copy(readOnly = readOnly, review = marksIn(state.blocks)) }

    /**
     * Found again whenever the blocks change, so a reread is followed. A block keeps the mark it had while the person
     * rewrites it, though its text no longer matches the review. A closed editor shows no page, so it says nothing of
     * itself to the marks, though a write it left behind still publishes its state.
     */
    private fun marksIn(blocks: List<NoteEditorBlock>): NoteEditorReview? {
        val itemId = store?.itemId ?: return null
        val review = changeMarks?.current?.value?.review?.takeIf { it.itemId == itemId && blocks.isNotEmpty() }
        if (!isClosed) changeMarks?.shows(this, itemId, review)
        return review?.let {
            val held = found?.takeIf { found -> found.review === it }
            held?.takeIf { found -> found.blocks == blocks }?.marks ?: findMarks(it, blocks, held)
        }
    }

    private fun findMarks(review: SempReview, blocks: List<NoteEditorBlock>, held: FoundMarks?): NoteEditorReview {
        val fresh = reviewMarks(review, blocks)
        val ids = blocks.mapTo(mutableSetOf()) { it.id }
        val marks = fresh.copy(
            added = fresh.added + held?.marks?.added.orEmpty().filter { it in ids },
            changed = fresh.changed + held?.marks?.changed.orEmpty().filter { it in ids },
        )
        found = FoundMarks(review, blocks, marks)
        return marks
    }

    /** Draws the marks as they come and go; a page that showed them is read again when they end. */
    private fun followChangeMarks() {
        val marks = changeMarks ?: return
        viewModelScope.launch {
            var shown = false
            marks.current.collect { marked ->
                val here = marked != null && marked.itemId == store?.itemId
                if (shown && !here) store?.reread()
                shown = here && marked?.review != null
                update { it }
            }
        }
        // Leaving a page that shows marks ends them, unless another editor still shows it.
        viewModelScope.coroutineContext.job.invokeOnCompletion { marks.gone(this) }
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: NoteEditorAction) {
        if (isClosed) return
        if (readOnly && !action.reads()) return
        when (action) {
            NoteEditorAction.Retry -> {
                checkRecord()
                store.load()
            }
            NoteEditorAction.Refresh -> {
                checkRecord()
                store.reread()
            }
            NoteEditorAction.DismissProblem -> {
                checkProblem = null
                update { it.copy(problem = null, problemFailure = null) }
            }
            NoteEditorAction.Flush -> store.flush()
            is NoteEditorAction.ShowText -> store.reread(action.markdown)
            is NoteEditorAction.MakeSubpage -> subpages.makeSubpage(action.blockId)
            is NoteEditorAction.OpenPage -> subpages.open(action.blockId)
            is NoteEditorAction.SetTitle -> subpages.rename(action.title, action.shown)
            is NoteEditorAction.Duplicate -> duplicate(action)
            NoteEditorAction.Undo -> replay(back = true)
            NoteEditorAction.Redo -> replay(back = false)
            is NoteEditorAction.Edit -> edit(action)
        }
    }

    private fun checkRecord() {
        val id = pageId ?: return
        val read = sharedRecord ?: return
        recordJob?.cancel()
        recordJob = viewModelScope.launch {
            val result = answer { read(id) }
            ensureActive()
            when (result) {
                is Answer.Done -> {
                    recordReadOnly = result.value
                    val solved = checkProblem
                    checkProblem = null
                    update { shown ->
                        solved?.let { shown.copy(problem = it.over, problemFailure = it.overKind) } ?: shown
                    }
                }
                is Answer.Rejected -> {
                    val (over, overKind) = checkProblem?.let { it.over to it.overKind }
                        ?: with(state.value) { problem to problemFailure }
                    checkProblem = CheckProblem(result.kind, over, overKind)
                    update { it.copy(problem = NoteEditorProblem.FAILED, problemFailure = result.kind) }
                }
            }
        }
    }

    /**
     * Applies [change], which the page and its writes make, as if a failed check for a shared record had raised
     * nothing: a problem of their own takes the place of the check's, also one that looks the same, and without one
     * the check's stays shown.
     */
    private fun updatePage(change: (NoteEditorState) -> NoteEditorState) {
        val check = checkProblem ?: return update(change)
        // Applied over no problem, a change shows whether it raises one, whatever was shown before the check.
        val raising = change(state.value.copy(problem = null, problemFailure = null))
        if (raising.problem != null) {
            checkProblem = null
            update { raising }
        } else {
            val changed = change(state.value.copy(problem = check.over, problemFailure = check.overKind))
            checkProblem = CheckProblem(check.kind, changed.problem, changed.problemFailure)
            update { changed.copy(problem = NoteEditorProblem.FAILED, problemFailure = check.kind) }
        }
    }

    private fun duplicate(action: NoteEditorAction.Duplicate) {
        val ids = action.blockIds.toSet()
        if (store.blocks.any { it.id in ids && it.type == PageBlockType.PAGE }) {
            if (isEditable()) subpages.duplicate(ids)
        } else {
            edit(action)
        }
    }

    private fun edit(action: NoteEditorAction.Edit) {
        if (!isEditable()) return
        val before = store.blocks
        val reduction = NoteEditorReducer.reduce(before, action, newId)
        if (reduction.blocks != before) {
            val typedIn = (action as? NoteEditorAction.SetRuns)?.blockId
            val takeBack = history.checkpoint()
            reduction.typed?.let { history.record(before, it, typedIn) }
            history.record(reduction.typed ?: before, reduction.blocks, typedIn.takeIf { reduction.typed == null })
            subpages.change(reduction.blocks) { takeBack().also { showHistory() } }
            showHistory()
        }
        if (reduction.movesCaret) {
            val caret = reduction.caret?.let { NoteEditorCaret(it.blockId, it.offset) }
            update { it.copy(caret = caret, caretRequest = it.caretRequest + 1, caretMark = reduction.caretMark) }
        }
        reduction.pendingMark?.let { emit(NoteEditorEffect.PendingMark(it)) }
    }

    /** Takes back or repeats an edit of this editor; the write of it is no change of its own for the undo center. */
    private fun replay(back: Boolean) {
        if (!isEditable()) return
        val takeBack = history.checkpoint()
        val change = history.replay(back, store.blocks, newId) ?: return
        subpages.change(change.blocks, isReplay = true) { takeBack().also { showHistory() } }
        val caret = change.caret?.let { NoteEditorCaret(it.blockId, it.offset) }
        update { it.copy(caret = caret, caretRequest = it.caretRequest + 1, caretMark = null) }
        showHistory()
    }

    private fun showHistory() = update { it.copy(canUndo = history.canUndo, canRedo = history.canRedo) }

    private fun isEditable(): Boolean = state.value.phase == NoteEditorPhase.CONTENT && !state.value.working
}

/** The failure [kind] of a check for a shared record, and the problem that was shown before it, with its kind. */
private class CheckProblem(val kind: FailureKind?, val over: NoteEditorProblem?, val overKind: FailureKind?)

/** The marks [review] gave the [blocks] they were last looked for in. */
private class FoundMarks(val review: SempReview, val blocks: List<NoteEditorBlock>, val marks: NoteEditorReview)

/** What a member who can only read may still do with the page: look at it, read it again and open a subpage. */
private fun NoteEditorAction.reads(): Boolean =
    this == NoteEditorAction.Retry || this == NoteEditorAction.Refresh || this == NoteEditorAction.DismissProblem ||
        this == NoteEditorAction.Flush || this is NoteEditorAction.ShowText || this is NoteEditorAction.OpenPage
