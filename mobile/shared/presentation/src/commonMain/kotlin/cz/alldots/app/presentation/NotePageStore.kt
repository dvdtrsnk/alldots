package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NoteRead
import cz.alldots.app.domain.note.NoteSource
import cz.alldots.app.domain.note.writtenBy
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The blocks of the note and their page on the server. Reading never writes: a Journal period without a page stays
 * without one until its first change. A change is written after a pause in typing, one write at a time, against the
 * version the page was read with, naming the Markdown it was edited from (what was last read or saved). A page
 * changed elsewhere meanwhile is merged three ways with the change by the repository, and the merge is shown in place,
 * the blocks it left unchanged keeping their ids; a change typed while that write was under way is merged into it and
 * written after the next pause. A change the server cannot be reached for is kept on the device and counts as saved
 * there; a page that could not be merged is read again, and editing ends
 * (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md). A change that neither the server nor
 * the device took, as far as a write answered with [FailureKind.UNAVAILABLE] tells, counts as only in the editor: the
 * next write carries it, and a page read again that differs is merged with it. So is a Journal page another device
 * created and the first write finds. Only the blocks a change touched are written anew; the others keep the Markdown
 * lines they were read from, as [NoteDocument.markdown] writes them at their place.
 *
 * Writes run in a scope of their own, which closing the ViewModel does not cancel: a write already sent finishes, and
 * a change still waiting for its pause when the ViewModel closes is written then. It is written for the
 * account the screen belongs to: once another person signed in, it is not written as theirs.
 */
@Suppress("TooManyFunctions") // The one writer of the note's blocks: each way they change is a function.
internal class NotePageStore(
    private val host: FlowHost<NoteEditorState, NoteEditorEffect>,
    private val source: NoteEditorSource,
    private val repositories: NoteRepositories,
    private val newId: () -> String,
    private val settings: NoteEditorSettings,
    private val gone: () -> Boolean,
    private val undo: NoteUndo? = null,
) {
    private val reads = NoteReads(source, repositories)
    var blocks: List<NoteBlock> = emptyList()
        private set
    var itemId: String? = null
        private set
    private var etag: String? = null

    /** The Markdown the page was read or written with last. */
    private var saved = ""

    /**
     * The Markdown of the last write when the server refused it and the device holds it; `null` otherwise. The next
     * write is edited from it, and goes out even when it only takes the refused change back.
     */
    private var refused: String? = null

    /**
     * Whether the last write, or the creation of a Journal page for it, was answered with [FailureKind.UNAVAILABLE] and
     * no page was shown since: what was typed after [base] then counts as only in the editor.
     */
    private var onlyHere = false

    /** The Markdown the next write is edited from. */
    private val base: String get() = refused ?: saved

    /** The Markdown a page read again keeps what was typed after; `null` when it takes the editor's place. */
    private val typedOver: String? get() = base.takeIf { onlyHere || refused != null }

    /** The Markdown of the write under way; `null` while there is none. */
    private var writing: String? = null

    /** The subpages the page holds, and still holds once the write under way is answered. */
    val heldPageIds: Set<String>
        get() = NoteDocument.pageIds(saved) intersect NoteDocument.pageIds(writing ?: saved)
    private var origin = NoteSource.NONE

    /** The account the text the server does not hold was typed for. */
    private var author: String? = null

    /** Whether the server holds no block of the page yet: it shows its blocks only once a write put them there. */
    private var serverBlank = true

    /** Counts what changed the blocks or their version, so a read answering after any of it is not applied. */
    private var generation = 0

    /** Whether a change from elsewhere was not read as a change waited to be written; it is read after the write. */
    private var missed = false

    /** Whether an edit, and not only its undo or redo, came since the last write. */
    private var edited = false
    private val writes = Mutex()
    private val writer = host.scope.forLastingWrites()

    /** The writes beside those of the blocks, such as the title. */
    val otherWrites = NoteOtherWrites(writer)
    private val owner = NoteOwnerText()
    private var loadJob: Job? = null

    /** The read of the page under way. */
    val reading: Job? get() = loadJob
    private var waitJob: Job? = null

    init {
        host.scope.coroutineContext.job.invokeOnCompletion { writer.launch { persist(ensurePage = false) } }
    }

    /**
     * Reads the page; a page not found that [gone] says an app module that owns databases was switched off for ends
     * the editor.
     */
    fun load() {
        loadJob?.cancel()
        waitJob?.cancel()
        host.update { NoteEditorState(titleEditable = (source as? NoteEditorSource.Page)?.titleEditable == true) }
        loadJob = host.scope.launch {
            val answered = reads.fetch()
            ensureActive()
            when (answered) {
                is Answer.Done -> apply(answered.value)
                is Answer.Rejected -> {
                    if (isGone(source, answered) && gone()) return@launch
                    host.update { it.copy(phase = NoteEditorPhase.ERROR, failure = answered.kind) }
                }
            }
        }
    }

    /**
     * Reads the page again in place; nothing happens while a change waits to be written or the page is not shown. An
     * answer is dropped when a change, a write or another read came meanwhile: it may be older than what they left.
     * The blocks the answer holds unchanged keep their ids, so the caret stays: the server tells of every write of the
     * page, this device's own included, and a reread follows each. An answer of the version the device holds already
     * changes nothing. After a write the server refused the page read holds the refused text, and what was typed since
     * is merged into it. So is a text that counts as only in the editor, as no answer says that the server or the
     * device took it; the merge is written after the pause.
     *
     * A note kept as text is not read: [text] is what its owner holds now, shown in place the same way, unless it is
     * the Markdown handed to the owner last (most often the owner's echo of it) or a change has not been handed to
     * the owner yet.
     *
     * A page the server answers with not found ends the editor when [gone] says an app module that owns databases was
     * switched off since the editor opened, as the server answers so for the page of an item the module hides; a page
     * that is not found with no such app module switched off was deleted, and stays as it was. A Journal period without
     * a page, which answers nothing, is not one. The answer counts only when nothing changed meanwhile, as for any
     * other answer, so a change typed since is never dropped with the screen.
     */
    fun reread(text: String? = null) {
        if (host.state.phase != NoteEditorPhase.CONTENT) return
        if (source is NoteEditorSource.Text && text != null) {
            owner.told(text, markdownOf(blocks), saved)
                ?.let { apply(NoteSnapshot(null, null, it, "", null), inPlace = true) }
        }
        missed = host.state.saving
        if (missed || source is NoteEditorSource.Text) return
        loadJob?.cancel()
        val seen = generation
        loadJob = host.scope.launch {
            val answered = reads.fetch()
            ensureActive()
            val current = generation == seen && !host.state.saving
            when {
                current && isGone(source, answered) && gone() -> Unit
                answered !is Answer.Done -> Unit
                // What came meanwhile may be older than the change this answer was dropped for telling of.
                !current -> reread()
                answered.value.isNews(host.state, etag, base) -> showFound(answered.value, typedOver)
            }
        }
    }

    /**
     * Shows [next] and writes it after the pause. [isReplay] when it takes back or repeats an edit made in this editor:
     * a write of such changes alone is not stored in the undo center, which holds the write of the edit already.
     */
    fun change(next: List<NoteBlock>, isReplay: Boolean = false) {
        typed()
        show(next, isReplay)
    }

    /** Notes who is typing. What is added to a text that was not written yet belongs to the author of that text. */
    private fun typed() {
        if (host.state.saving || refused != null || markdownOf(blocks) != saved) return
        author = host.scope.accountOr(repositories.pages.author())
    }

    private fun show(next: List<NoteBlock>, isReplay: Boolean) {
        blocks = next
        if (!isReplay) edited = true
        generation++
        val pending = refused != null || markdownOf(next) != saved
        host.update { it.copy(blocks = next.toEditor(), wordCount = NoteDocument.wordCount(next), saving = pending) }
        waitJob?.cancel()
        waitJob = host.scope.launch {
            delay(settings.saveDelayMillis)
            // Typing cancels only the pause: a write already sent may have reached the server, and its new version
            // must be kept.
            writer.launch { persist(ensurePage = false) }
        }
    }

    /** The Markdown [blocks] are written as: a text its owner keeps has the dates as they were typed. */
    private fun markdownOf(blocks: List<NoteBlock>): String =
        NoteDocument.markdown(blocks, origin, isOwnerText = source is NoteEditorSource.Text)

    /** Writes a waiting change at once. */
    fun flush() {
        waitJob?.cancel()
        writer.launch { persist(ensurePage = false) }
    }

    /**
     * Writes every change and makes sure the page exists and the server holds the blocks shown; its item id, or
     * `null` when that failed.
     */
    suspend fun persisted(): String? {
        typed()
        waitJob?.cancel()
        return if (writer.async { persist(ensurePage = true) }.await()) itemId else null
    }

    /**
     * Reads the page again after the server changed it; `false` when that failed. [inPlace] keeps the ids of the blocks
     * that did not change, and the caret with them. [typedSince] is the Markdown whose write was not taken: what was
     * typed after it is still in no write, so it is merged into the page read and written next.
     */
    suspend fun refresh(
        inPlace: Boolean = false,
        typedSince: String? = null,
    ): Boolean = when (val answered = reads.fetch()) {
        is Answer.Done -> {
            apply(answered.value, inPlace, typedSince)
            true
        }
        is Answer.Rejected -> {
            host.update { it.failed(answered.kind) }
            false
        }
    }

    /**
     * Shows [snapshot]; [inPlace] keeps the ids of the blocks it holds unchanged. What was typed after the Markdown
     * [typedSince], if any, is merged into it, both read as changes of [over], and written next.
     */
    private fun apply(
        snapshot: NoteSnapshot,
        inPlace: Boolean = false,
        typedSince: String? = null,
        over: String? = typedSince,
    ) {
        val before = blocks
        val typed = markdownOf(blocks)
        generation++
        itemId = snapshot.itemId
        etag = snapshot.etag
        serverBlank = snapshot.markdown.isBlank()
        if (source is NoteEditorSource.Text) owner.shows(snapshot.markdown)
        val parsed = NoteDocument.parse(snapshot.markdown, newId)
        val read = if (inPlace) NoteMerge.adopt(blocks, parsed) else parsed
        blocks = read.blocks
        origin = read.source
        saved = markdownOf(blocks)
        refused = null
        onlyHere = false
        host.update {
            it.copy(
                phase = NoteEditorPhase.CONTENT,
                failure = null,
                title = snapshot.title,
                path = snapshot.path.toPath(),
                blocks = blocks.toEditor(),
                wordCount = NoteDocument.wordCount(blocks),
                lastEditedAt = snapshot.lastEditedAt,
                saving = false,
            )
        }
        if (typedSince != null && over != null && typed != typedSince) {
            val merged = NoteDocument.parse(NoteMerge.merge(over, typed, saved), newId)
            show(NoteMerge.adopt(before, merged).blocks, isReplay = false)
        }
    }

    /**
     * Shows [found] in place, with what was typed after [typedSince], if any, merged into it. A page the server holds no
     * block of shows an empty one, which is no line of either text: merged over it, the first lines of both would be
     * taken for one block, so the two are merged over a page without any. A [found] that is blank shows that block too,
     * and is merged over it.
     */
    private fun showFound(found: NoteSnapshot, typedSince: String?) {
        val hadNoBlock = serverBlank && refused == null && found.markdown.isNotBlank()
        apply(found, inPlace = true, typedSince, over = if (hadNoBlock) "" else typedSince)
    }

    private suspend fun persist(ensurePage: Boolean): Boolean = writes.withLock {
        val markdown = markdownOf(blocks)
        when {
            source is NoteEditorSource.Text -> {
                if (markdown != saved) host.emit(NoteEditorEffect.TextChanged(markdown, owner.handed(markdown)))
                saved = markdown
                host.update { it.copy(saving = false) }
                true
            }
            // A page nobody wrote on shows one empty block the server does not hold; a subpage operation needs it there.
            markdown == saved && refused == null && !(ensurePage && (itemId == null || serverBlank)) -> true
            else -> {
                writing = markdown
                write(markdown, ensurePage).also { writing = null }
            }
        }
    }.also {
        // A text that was not written and that the device does not hold is only here: it stays until a write succeeds.
        if (missed && (refused != null || markdownOf(blocks) == saved)) reread()
    }

    private suspend fun write(markdown: String, ensurePage: Boolean): Boolean {
        val typedBy = author
        val id = itemId ?: created(ensurePage)
        val token = etag
        val before = saved
        if (id == null || token == null) return false
        val hadEdits = edited
        val center = undo.takeIf { hadEdits }
        edited = false
        val answered = answer { repositories.pages.replace(id, markdown, token, base, typedBy) }
        onlyHere = answered.isUnavailable()
        // What the server, or the device until the server can be reached, holds now; `null` when nothing was written.
        val holds = when (answered) {
            is Answer.Rejected -> {
                host.update { it.failed(answered.kind) }
                null
            }
            is Answer.Done -> when (val written = answered.value) {
                PageWrite.Conflict -> {
                    if (refresh(inPlace = true, typedSince = markdown)) host.update { it.reloaded() }
                    null
                }
                is PageWrite.Saved -> {
                    etag = written.etag
                    center?.written(id, before, markdown, typedBy)
                    markdown
                }
                is PageWrite.Refused -> {
                    refused = markdown
                    host.update { it.failed(written.kind) }
                    null
                }
                PageWrite.Kept -> {
                    center?.written(id, before, markdown, typedBy)
                    markdown
                }
                is PageWrite.Merged -> {
                    etag = written.etag
                    val read = shownAfterMerge(blocks, origin, markdown, written.markdown, newId)
                    blocks = read.blocks
                    origin = read.source
                    host.update { it.copy(blocks = blocks.toEditor(), wordCount = NoteDocument.wordCount(blocks)) }
                    center?.written(id, before, markdown, typedBy)
                    written.markdown
                }
            }
        }
        if (holds == null) {
            // A change not written stays in the editor, so the write that succeeds later is the one undo takes back.
            edited = edited or (hadEdits and (markdownOf(blocks) != saved))
        } else {
            generation++
            saved = holds
            val solved = refused != null
            refused = null
            serverBlank = holds.isBlank()
            val pending = markdownOf(blocks) != saved
            host.update { it.written(pending, settings.now(), solved) }
        }
        return holds != null
    }

    /**
     * Creates the page of a Journal period on its first change; `null` when that failed or found a page another device
     * wrote on meanwhile. That page is not written over: what was typed is merged into it, in place, and the merge is
     * written after the pause, or at once when the editor is closed, as no pause starts then. With [ensurePage] an
     * action asked for the page and is not done, which the banner of a page read again tells.
     */
    private suspend fun created(ensurePage: Boolean): String? {
        val period = (source as? NoteEditorSource.Journal)?.let { JournalPeriod(it.kind.toType(), it.period) }
            ?: return null
        val answered = answer {
            repositories.pages.writtenBy(author) { repositories.journal.ensurePage(period) }
        }
        val document = when (val made = answered) {
            is Answer.Rejected -> made
            is Answer.Done -> reads.document(made.value, "", null)
        }
        return when (document) {
            is Answer.Rejected -> {
                onlyHere = document.isUnavailable()
                host.update { it.failed(document.kind) }
                null
            }
            is Answer.Done -> if (document.value.markdown.isBlank()) {
                itemId = document.value.itemId
                etag = document.value.etag
                itemId
            } else {
                showFound(document.value, typedSince = base)
                if (ensurePage) host.update { it.reloaded() }
                if (!host.scope.isActive) flush()
                null
            }
        }
    }
}

/** The text a note kept as text is edited from, as its owner holds it: not in the form the editor writes it in. */
private class NoteOwnerText {
    private var text = ""

    /** The owner's text the change waiting to be handed over was typed over, once the owner has another one. */
    private var shown: String? = null

    /** The editor shows [now], which its owner holds. */
    fun shows(now: String) {
        shown = null
        text = now
    }

    /**
     * The owner holds [now] while the editor holds [edited] and handed [saved] over last. Answers [now] when the
     * editor is to show it: not when it is what was handed over, nor while a change waits, which is then typed over
     * the text the owner held before.
     */
    fun told(now: String, edited: String, saved: String): String? {
        val waits = edited != saved
        shown = if (waits && now != saved) shown ?: text else null
        text = now
        return now.takeIf { it != saved && !waits }
    }

    /** The owner takes [markdown]; answers the text it was typed over when that is not the owner's any more. */
    fun handed(markdown: String): String? = shown.also {
        shown = null
        text = markdown
    }
}

/**
 * What the editor shows once the page holds [written], the merge of [sent] with what changed elsewhere: a change typed
 * meanwhile ([blocks] read with [origin]) is merged into it, and the blocks it left unchanged keep their ids, so the
 * caret stays where it was.
 */
private fun shownAfterMerge(
    blocks: List<NoteBlock>,
    origin: NoteSource,
    sent: String,
    written: String,
    newId: () -> String,
): NoteRead {
    val current = NoteDocument.markdown(blocks, origin)
    val shown = if (current == sent) written else NoteMerge.merge(sent, current, written)
    return NoteMerge.adopt(blocks, NoteDocument.parse(shown, newId))
}

/**
 * Whether this answer differs from what the editor holds: [state], the version [etag] and the Markdown [saved]. What it
 * holds already (most often the echo of its own write) is not applied again: applying it in place would race with typing
 * the editor has not reported yet. An undo kept on the device leaves the version as it was, so the text counts too.
 */
private fun NoteSnapshot.isNews(state: NoteEditorState, etag: String?, saved: String) = this.etag != etag ||
    title != state.title || path.toPath() != state.path || canonical(markdown) != saved

/** [markdown] as the editor writes it back unchanged. */
private fun canonical(markdown: String): String {
    var last = 0
    val read = NoteDocument.parse(markdown) { "read-${++last}" }
    return NoteDocument.markdown(read.blocks, read.source)
}

/** A write ended at [at]; [solved] when it also put a refused one right, whose failure is over then. */
private fun NoteEditorState.written(saving: Boolean, at: String, solved: Boolean) = copy(
    saving = saving,
    lastEditedAt = at,
    problem = problem?.takeUnless { solved && it == NoteEditorProblem.FAILED },
)

/** The page was read again because it changed elsewhere; editing ends. */
internal fun NoteEditorState.reloaded() =
    copy(problem = NoteEditorProblem.RELOADED, caret = null, caretRequest = caretRequest + 1, caretMark = null)

internal fun NoteEditorState.failed(kind: FailureKind?) =
    copy(saving = false, working = false, problem = NoteEditorProblem.FAILED, problemFailure = kind)

/** Whether this answer to a write leaves the text with neither the server nor the device, as far as it tells. */
private fun Answer<*>.isUnavailable(): Boolean = (this as? Answer.Rejected)?.kind == FailureKind.UNAVAILABLE

/** Whether [answered] says the page of an item is not there: deleted, or hidden by an app module that went off. */
private fun isGone(source: NoteEditorSource, answered: Answer<*>): Boolean =
    source is NoteEditorSource.Page && (answered as? Answer.Rejected)?.kind == FailureKind.NOT_FOUND
