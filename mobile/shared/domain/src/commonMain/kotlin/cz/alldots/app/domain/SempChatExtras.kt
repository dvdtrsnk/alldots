package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** The largest file a message takes, which is what the server takes. */
const val SEMP_MAX_FILE_BYTES: Long = 100L * 1024 * 1024

/** The longest file name in UTF-8 bytes that an upload takes. */
private const val MAX_FILE_NAME_BYTES = 200

/** The most of a mention query that is searched. */
const val SEMP_MENTION_QUERY_MAX = 60

private const val MENTION_LINK_PREFIX = "alldots://items/"
private val MENTION_LINK = Regex("\\[@([^\\]\\n]*)]\\(alldots://items/([0-9a-fA-F-]{36})\\)")

/** The Files item an upload made. */
data class SempUpload(val itemId: String, val databaseId: String)

/** An object the person can mention; [projectTitle] is the project it belongs to. */
data class SempMentionHit(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String?,
    val title: String,
    val projectTitle: String?,
)

/**
 * A mention inside the text a person writes: the [length] UTF-16 units from [start] show as `@[title]` and stand for
 * the item [itemId] of the database [databaseId].
 */
data class SempMentionSpan(
    val start: Int,
    val length: Int,
    val itemId: String,
    val databaseId: String,
    val title: String,
)

/** A mention of a stored message, where its `@title` is in the text the person reads. */
data class SempTextMention(val start: Int, val length: Int, val itemId: String)

/** The text of a message as the person reads it, with where its mentions are. */
data class SempReadText(val text: String, val mentions: List<SempTextMention>)

/** The `@` the person is typing after: where it is and what follows it up to the cursor. */
data class SempMentionTrigger(val start: Int, val query: String)

/**
 * How mentions travel in the text of a message: each is a Markdown link `[@title](alldots://items/id)` where the person
 * put it, so the reader of the text knows both the object and the sentence it belongs to.
 */
object SempMentionText {

    /** The text to send for [text] with [mentions]; a span that overlaps another or ends outside the text stays text. */
    fun encode(text: String, mentions: List<SempMentionSpan>): String {
        val result = StringBuilder()
        var at = 0
        for (mention in mentions.sortedBy { it.start }) {
            val end = mention.start + mention.length
            if (mention.start < at || mention.length <= 0 || end > text.length) continue
            val title = mention.title.filterNot { it == '[' || it == ']' || it == '\n' || it == '\r' }
            result.append(text, at, mention.start)
            result.append("[@$title]($MENTION_LINK_PREFIX${mention.itemId})")
            at = end
        }
        result.append(text, at, text.length)
        return result.toString()
    }

    fun read(sent: String): SempReadText {
        val result = StringBuilder()
        val mentions = mutableListOf<SempTextMention>()
        var at = 0
        for (match in MENTION_LINK.findAll(sent)) {
            result.append(sent, at, match.range.first)
            val shown = "@${match.groupValues[1]}"
            mentions += SempTextMention(result.length, shown.length, match.groupValues[2])
            result.append(shown)
            at = match.range.last + 1
        }
        result.append(sent, at, sent.length)
        return SempReadText(result.toString(), mentions)
    }

    /**
     * The mention being typed at [caret]: an `@` at the start or after a blank or an opening bracket, on the caret's
     * line, not part of a mention already made, and followed by at most [SEMP_MENTION_QUERY_MAX] characters that do not
     * start with a blank.
     */
    fun trigger(text: String, caret: Int, mentions: List<SempMentionSpan>): SempMentionTrigger? {
        val at = if (caret in 1..text.length) text.lastIndexOf('@', caret - 1) else -1
        if (at < 0) return null
        val query = text.substring(at + 1, caret)
        val opens = at == 0 || text[at - 1].isWhitespace() || text[at - 1] == '('
        val made = mentions.any { at >= it.start && at < it.start + it.length }
        val oneLine = query.length <= SEMP_MENTION_QUERY_MAX && '\n' !in query
        val fits = oneLine && query.firstOrNull()?.isWhitespace() != true
        return if (opens && !made && fits) SempMentionTrigger(at, query) else null
    }
}

/** Uploads a file for a message. A file that is too large is refused here, a too long name is cut before its suffix. */
class UploadSempFile(private val repository: SempRepository) {
    suspend operator fun invoke(name: String, mimeType: String, bytes: ByteArray): RepositoryResult<SempUpload> {
        if (bytes.size > SEMP_MAX_FILE_BYTES) return RepositoryResult.Failure(FailureKind.REJECTED)
        return repository.uploadFile(fitted(name), mimeType, bytes)
    }

    private fun fitted(name: String): String {
        val clean = name.filterNot { it == '\n' || it == '\r' }.trim().ifEmpty { "file" }
        if (clean.encodeToByteArray().size <= MAX_FILE_NAME_BYTES) return clean
        val dot = clean.lastIndexOf('.')
        val suffix = if (dot > 0 && clean.length - dot <= MAX_SUFFIX) clean.substring(dot) else ""
        var stem = clean.dropLast(suffix.length)
        while (stem.isNotEmpty() && (stem + suffix).encodeToByteArray().size > MAX_FILE_NAME_BYTES) {
            stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
        }
        return stem + suffix
    }

    private companion object {
        const val MAX_SUFFIX = 16
    }
}

/** The objects a mention can name for [query]; a blank query lists the recently changed ones. */
class FindSempMentions(private val repository: SempRepository) {
    suspend operator fun invoke(query: String): RepositoryResult<List<SempMentionHit>> =
        repository.mentions(query.trim().take(SEMP_MENTION_QUERY_MAX))
}

enum class SempReviewMark { SAME, ADDED, CHANGED, REMOVED }

/** A stretch of the page as Markdown, and what the reply did to it. */
data class SempReviewSegment(val mark: SempReviewMark, val markdown: String)

/** A property the reply changed, as the person reads its values; `null` where it had or has none. */
data class SempReviewProperty(val key: String, val label: String, val before: String?, val after: String?)

/** What one reply did to one item. */
data class SempReview(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String?,
    val tenant: Tenant,
    val title: String?,
    val change: SempChangeKind,
    val revertible: Boolean,
    val revertedAt: String?,
    val properties: List<SempReviewProperty>,
    val segments: List<SempReviewSegment>,
) {
    val canRevert: Boolean get() = revertible && revertedAt == null
}

/** The changes of the reply [messageId] that the page of the item [itemId] shows; [review] once they are read. */
data class SempMarkedChanges(val messageId: String, val itemId: String, val review: SempReview? = null)

/** Which page shows what a reply changed in it, shared by the chat that asks for it and the page that draws it. */
class SempChangeMarks {
    private val flow = MutableStateFlow<SempMarkedChanges?>(null)
    val current: StateFlow<SempMarkedChanges?> = flow.asStateFlow()

    /** The editors that show the marked item, each with the review it drew last. Used on the main thread only. */
    private val editors = mutableMapOf<Any, Editor>()

    private class Editor(val itemId: String, val drawn: SempReview?)

    /** Asking again for what is already marked keeps the review that was read. */
    fun show(messageId: String, itemId: String) {
        flow.update {
            if (it?.messageId == messageId && it.itemId == itemId) it else SempMarkedChanges(messageId, itemId)
        }
    }

    /** Takes [review], unless the marks moved to another reply or item while it was read. */
    fun loaded(shown: SempMarkedChanges, review: SempReview) {
        flow.compareAndSet(shown, shown.copy(review = review))
    }

    fun end() {
        flow.value = null
    }

    /** Ends the marks if they are those of [itemId], whose screen was left. */
    fun left(itemId: String) {
        flow.update { if (it?.itemId == itemId) null else it }
    }

    /** [editor] shows the page of [itemId] and has drawn [review] on it now, null when it has nothing to draw. */
    fun shows(editor: Any, itemId: String, review: SempReview?) {
        if (flow.value?.itemId == itemId) {
            editors[editor] = Editor(itemId, review ?: editors[editor]?.drawn)
        } else {
            editors.remove(editor)
        }
    }

    /**
     * [editor] is gone. With the last editor of its item go the marks it drew, or marks not read yet when it never drew
     * any; newer ones stay.
     */
    fun gone(editor: Any) {
        val gone = editors.remove(editor) ?: return
        if (editors.values.any { it.itemId == gone.itemId }) return
        flow.update { if (it?.itemId == gone.itemId && it.review === gone.drawn) null else it }
    }

    /** A screen around the page of [itemId] closed; an editor that still shows the page keeps the marks. */
    fun closed(itemId: String) {
        if (editors.values.none { it.itemId == itemId }) left(itemId)
    }
}

/** An item a revert left alone; [changedSince] says the person changed it after the reply. */
data class SempRevertConflict(val itemId: String, val changedSince: Boolean)

data class SempRevertResult(
    val revertedAt: String?,
    val reverted: List<String>,
    val conflicts: List<SempRevertConflict>,
) {
    /** The items the revert wrote to; one changed since the reply was written to in part. */
    val undone: Set<String> get() = (reverted + conflicts.filter { it.changedSince }.map { it.itemId }).toSet()

    fun notice(messageId: String) = SempRevertNotice(messageId, undone, conflicts.map { it.itemId }.toSet())
}

class LoadSempReview(private val repository: SempRepository) {
    suspend operator fun invoke(messageId: String, itemId: String): RepositoryResult<SempReview> =
        repository.review(messageId, itemId)
}

/** A revert of the reply [messageId] wrote to the [undone] items; [conflicted] were not taken back whole. */
data class SempRevertNotice(val messageId: String, val undone: Set<String>, val conflicted: Set<String>) {
    /** Every item was left alone, so the reply stands as it did. */
    val wroteNothing: Boolean get() = undone.isEmpty() && conflicted.isNotEmpty()
}

/** Tells every screen that shows a reply's changes when they are taken back on another one. */
class SempReverts {
    private val flow = MutableSharedFlow<SempRevertNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<SempRevertNotice> = flow.asSharedFlow()

    internal fun tell(notice: SempRevertNotice) {
        flow.tryEmit(notice)
    }
}

/** Takes back every change of the reply [messageId]. */
class RevertSempChanges(private val repository: SempRepository, private val reverts: SempReverts) {
    suspend operator fun invoke(messageId: String): RepositoryResult<SempRevertResult> {
        val result = repository.revert(messageId)
        if (result is RepositoryResult.Content) {
            reverts.tell(result.value.notice(messageId))
        }
        return result
    }
}

/**
 * What a message names: the [required] objects, which are its files and staged ones, and then as many of the
 * [mentioned] ones as fit, since a mention names its item in the text too. `null` when the required ones alone are
 * more than a message takes.
 */
fun sempMessageRefs(required: List<SempRefInput>, mentioned: List<SempRefInput>): List<SempRefInput>? {
    val needed = required.distinctBy { it.kind to it.id }
    if (needed.size > SEMP_MAX_CONTEXT) return null
    return (needed + mentioned).distinctBy { it.kind to it.id }.take(SEMP_MAX_CONTEXT)
}
