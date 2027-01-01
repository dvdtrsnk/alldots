package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.PageWrite
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The item's page: reads it with its version, and saves a draft with the version and the Markdown the draft was made
 * from, whatever the page shows by then, so what was written elsewhere in the meantime is merged with the draft or
 * refuses it, and is not overwritten.
 *
 * Saves run one after another in a scope of their own, which closing the ViewModel does not cancel; once it is closed
 * their answers change nothing. Only the answer of the last save given is shown. A save is made for the account the
 * screen belongs to, so one that waited, or was given, while another person is signed in is not written as theirs.
 */
internal class ItemPageFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    private val reads: CollectionReads,
    private val writes: CollectionWrites,
    private val itemId: String,
) {
    private var job: Job? = null
    private val writer = host.scope.forLastingWrites()
    private val writing = Mutex()

    /** The saves that are not answered yet. */
    private var saves = 0

    /** Whether a reread was asked for while a save ran; the page is read once it is answered. */
    private var missed = false

    /** The draft that nobody is known to have taken, neither the server nor the device; trying again saves it. */
    private var unsent: GivenSave? = null

    /** A draft with the account that gave it, which trying again keeps. */
    private class GivenSave(val draft: ItemAction.Page.Save, val author: String?)

    fun handle(action: ItemAction.Page) {
        when (action) {
            ItemAction.Page.Reload -> load()
            is ItemAction.Page.Save -> save(action)
        }
    }

    /** Reads the page, or saves the draft that is still only here; nothing happens while a save runs. */
    fun load() {
        if (saves > 0) return
        unsent?.let { save(it.draft, it.author) } ?: read()
    }

    /**
     * Reads the page again behind the one shown, after it may have changed elsewhere; nothing happens while the page is
     * read or failed, and while it is saved or read again the reread waits for the answer. Another version or Markdown replaces the
     * one shown; a failed read keeps it, as a quiet reread of the item does. A page nobody has begun to read, as the
     * reread took the place of the item's first read, is loaded.
     */
    fun reread() {
        when {
            host.state.page.status == PageStatus.LOADING && job?.isActive != true -> load()
            // One read follows the one under way, however often the item is read again meanwhile.
            saves > 0 || (host.state.page.status == PageStatus.READY && job?.isActive == true) -> missed = true
            host.state.page.status == PageStatus.READY -> readBehind()
        }
    }

    private fun readBehind() {
        job?.cancel()
        job = host.scope.launch {
            val answered = answer { reads.page(itemId) }
            ensureActive()
            val shown = host.state.page
            if (answered is Answer.Done &&
                (answered.value.etag != shown.version || answered.value.markdown != shown.markdown)
            ) {
                show(answered.value.markdown, answered.value.etag)
            }
            if (missed) {
                missed = false
                readBehind()
            }
        }
    }

    private fun read() {
        job?.cancel()
        // This read answers the reread that waited for the one it replaces.
        missed = false
        host.update { it.copy(page = it.page.copy(status = PageStatus.LOADING)) }
        job = host.scope.launch {
            val answered = answer { reads.page(itemId) }
            ensureActive()
            when (answered) {
                is Answer.Rejected -> failed(answered.kind)
                is Answer.Done -> show(answered.value.markdown, answered.value.etag)
            }
        }
    }

    private fun save(draft: ItemAction.Page.Save, author: String? = host.scope.accountOr(writes.author())) {
        unsent = null
        job?.cancel()
        saves++
        host.update { it.copy(page = it.page.copy(status = PageStatus.SAVING)) }
        writer.launch {
            writing.withLock {
                val answered =
                    answer { writes.replacePage(itemId, draft.markdown, draft.version, draft.base, author) }
                saves--
                // A save that waits holds the newer draft, and its answer is the one to show.
                if (saves == 0 && host.scope.isActive) saved(GivenSave(draft, author), answered)
            }
        }
    }

    private fun saved(save: GivenSave, answered: Answer<PageWrite>) {
        val draft = save.draft
        when (answered) {
            is Answer.Rejected -> {
                if (answered.kind == FailureKind.UNAVAILABLE) unsent = save
                failed(answered.kind)
            }
            is Answer.Done -> when (val written = answered.value) {
                is PageWrite.Saved -> show(draft.markdown, written.etag)
                PageWrite.Kept -> show(draft.markdown, draft.version)
                is PageWrite.Merged -> show(written.markdown, written.etag)
                is PageWrite.Refused -> failed(written.kind)
                PageWrite.Conflict -> if (writes.keepsPages) {
                    read()
                } else {
                    unsent = save
                    failed(FailureKind.REJECTED)
                }
            }
        }
        if (missed && host.state.page.status == PageStatus.READY) {
            missed = false
            reread()
        }
    }

    private fun show(markdown: String, version: String) =
        host.update { it.copy(page = PageView(PageStatus.READY, markdown, null, version)) }

    private fun failed(kind: FailureKind?) =
        host.update { it.copy(page = it.page.copy(status = PageStatus.ERROR, failure = kind)) }
}
