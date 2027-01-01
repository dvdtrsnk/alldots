package cz.alldots.app.presentation

import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.mailWrite
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What a batch does to the rows of the thread list that is shown. */
internal interface MailBatchRows {
    fun shown(): List<MailThreadItem>

    fun showUnread(threadId: String, unread: Boolean)

    fun showFlagged(threadId: String, flagged: Boolean)

    /** Takes the rows that [to] moves out of the shown list away, before the server has moved them. */
    fun hide(threadIds: List<String>, to: MailThreadMove)

    /** Puts back what [hide] took away. */
    fun bringBack(threadIds: List<String>)

    /** The batch ended; [failed] says a thread of it was not changed, for [refusal] if the server named a reason. */
    fun ended(failed: Boolean, refusal: MailRefusal?)
}

/**
 * Changes several threads of the list as one step: the rows show the change at once, a thread the server did not
 * change shows as it was, and the undo center gets one entry for those it did. The writes go one after the other,
 * because the server changes the threads of a person one at a time, and all of them are sent also when the list closes
 * meanwhile. While [running] the list must not read itself again, or a row not written yet would jump back.
 */
internal class MailBatchFlow(
    private val scope: CoroutineScope,
    private val mail: MailRepository,
    private val undo: MailUndo?,
    private val rows: MailBatchRows,
) {
    private var batches = 0
    val running get() = batches > 0

    fun onAction(action: MailThreadsAction.Batch) = when (action) {
        is MailThreadsAction.SetRead -> setRead(action.threadIds, action.read)
        is MailThreadsAction.SetFlagged -> setFlagged(action.threadIds, action.flagged)
        is MailThreadsAction.Move -> move(action.threadIds, action.to)
    }

    private fun setRead(threadIds: List<String>, read: Boolean) {
        val changed = threadIds.changing { it.unread == read }
        changed.forEach { rows.showUnread(it, unread = !read) }
        run(
            changed,
            write = { mailWrite { mail.setRead(it, read) } },
            failed = { ids -> ids.forEach { rows.showUnread(it, unread = read) } },
            done = { undo?.read(it, read) },
        )
    }

    private fun setFlagged(threadIds: List<String>, flagged: Boolean) {
        val changed = threadIds.changing { it.flagged != flagged }
        changed.forEach { rows.showFlagged(it, flagged) }
        run(
            changed,
            write = { mailWrite { mail.setFlagged(it, flagged) } },
            failed = { ids -> ids.forEach { rows.showFlagged(it, !flagged) } },
            done = { undo?.flagged(it, flagged) },
        )
    }

    private fun move(threadIds: List<String>, to: MailThreadMove) {
        rows.hide(threadIds, to)
        run(
            threadIds,
            write = { mailWrite { mail.move(it, to) } },
            failed = { rows.bringBack(it) },
            done = { undo?.moved(it, to) },
        )
    }

    /** Those of [this] that a write changes; a thread the list has no row of may be either way, so it is written. */
    private fun List<String>.changing(isChanged: (MailThreadItem) -> Boolean): List<String> {
        val shown = rows.shown().associateBy { it.threadId }
        return filter { id -> shown[id]?.let(isChanged) != false }
    }

    private fun run(
        threadIds: List<String>,
        write: suspend (String) -> MailWrite<*>,
        failed: (List<String>) -> Unit,
        done: suspend (List<String>) -> Unit,
    ) {
        if (threadIds.isEmpty()) return
        batches += 1
        scope.launch {
            val failures = withContext(NonCancellable) {
                val failures = threadIds.mapNotNull { id -> (write(id) as? MailWrite.Failed)?.let { id to it } }.toMap()
                done(threadIds - failures.keys)
                failures
            }
            batches -= 1
            ensureActive()
            if (failures.isNotEmpty()) failed(failures.keys.toList())
            rows.ended(failures.isNotEmpty(), failures.values.firstNotNullOfOrNull { it.refusal })
        }
    }
}

internal fun List<MailThreadItem>.withFlagged(threadId: String, flagged: Boolean) =
    map { if (it.threadId == threadId) it.copy(flagged = flagged) else it }

/**
 * Whether a thread leaves the shown list when it is moved [to] somewhere: every list loses what is trashed (the server
 * refuses what is in the trash or the junk already) and the inbox what is archived. What a folder's list loses to the
 * archive depends on where the messages of the thread are, which only the server knows.
 */
internal fun MailThreadsState.losesRowsTo(to: MailThreadMove): Boolean = when (to) {
    MailThreadMove.ARCHIVE -> folderId == null && box == MailListBox.INBOX && filter != MailListFilter.FLAGGED
    MailThreadMove.TRASH -> true
    MailThreadMove.RESTORE -> false
}
