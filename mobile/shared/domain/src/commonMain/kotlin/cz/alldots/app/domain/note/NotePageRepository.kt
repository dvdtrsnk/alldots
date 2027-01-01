package cz.alldots.app.domain.note

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageInlineParser
import cz.alldots.app.domain.PageMarkdown
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WrittenFor
import kotlinx.coroutines.withContext

/**
 * A block as the server's summary of a page lists it: the [id] the subpage operations name, and what tells which block
 * of the editor it is, its [type], its [plainText] and the page a page block links ([pageId]).
 */
data class NotePageBlock(val id: String, val type: PageBlockType, val plainText: String, val pageId: String? = null) {

    /** Whether [block] of the editor is this block: a page block by its page, any other by its type and plain text. */
    fun isShownAs(block: NoteBlock): Boolean = type == block.type &&
        if (type == PageBlockType.PAGE) pageId == block.pageId else plainText == block.plainText

    companion object {
        /**
         * The block the summary lists as [id] with the type key [type], its text as inline Markdown ([text]) and
         * [pageId], read the way the editor reads the page: a type this app does not know, and a page block without
         * a page, are text.
         */
        fun of(id: String, type: String, text: String, pageId: String?): NotePageBlock {
            val known = PageMarkdown.blockTypeOf(type)
                ?.takeUnless { it == PageBlockType.PAGE && pageId.isNullOrEmpty() }
                ?: PageBlockType.TEXT
            val plainText = PageInlineParser.parse(text.trim()).joinToString("") { it.text }
            return NotePageBlock(id, known, plainText, pageId.takeIf { known == PageBlockType.PAGE })
        }
    }
}

/**
 * One item on the way to a subpage: the item whose page holds the next one, or the subpage itself. [title] is its own,
 * empty when it has none; a page of the diary names its [period].
 */
data class NotePathStep(
    val itemId: String,
    val title: String,
    val databaseKey: String?,
    val period: JournalPeriod? = null,
)

/**
 * What the server says about a page beside its Markdown: its [title], its [blocks] in order and when it was last
 * edited (`null` for a page never written). [path] leads to a subpage from the outermost item to the subpage itself;
 * it is empty for the page of any other item.
 */
data class NotePageInfo(
    val title: String,
    val blocks: List<NotePageBlock>,
    val lastEditedAt: String?,
    val path: List<NotePathStep> = emptyList(),
)

/**
 * The page routes the note editor uses. The page itself is read and replaced as canonical Markdown against its
 * version; making a subpage out of a block, copying a subpage tree and renaming a subpage use the page operations.
 * Every failure is a value.
 */
interface NotePageRepository {
    suspend fun read(itemId: String): RepositoryResult<PageDocument>

    /**
     * Names the account signed in now, `null` when nobody is: what is written later for the person who wrote it is
     * handed over with this name. Signing in again gives another name, also to the same person.
     */
    fun author(): String?

    /**
     * Replaces the page with [markdown], edited from [base] (the Markdown last read or written), when [etag] is still
     * its version; otherwise [PageWrite.Conflict], or the merge or the kept change that [PageWrite] describes.
     * A text of another [author] than the account signed in once its turn comes is neither sent nor kept, and fails.
     */
    suspend fun replace(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String? = author(),
    ): RepositoryResult<PageWrite>

    suspend fun info(itemId: String): RepositoryResult<NotePageInfo>

    /**
     * Turns the block [blockId] of the page into a subpage whose title is the block's text, and answers the item id of
     * that subpage; `null` while the change waits on the device, since only the server names it.
     */
    suspend fun subpageFromBlock(itemId: String, blockId: String): RepositoryResult<String?>

    /** Copies the subpage [pageItemId] with every page under it; the copy's block goes right after the original. */
    suspend fun duplicateSubpage(pageItemId: String): RepositoryResult<Unit>

    /**
     * Takes the subpages [pageItemIds] out of the trash; the server puts their blocks back where they were in the page
     * above. Refused when one of them is not in the trash.
     */
    suspend fun restoreSubpages(pageItemIds: List<String>): RepositoryResult<Unit>

    /**
     * Gives the page [title]. [over] is the title the person saw: in a space the name is refused when another member
     * gave the page a different one.
     */
    suspend fun rename(pageItemId: String, title: String, over: String? = null): RepositoryResult<Unit>
}

/**
 * Makes [write] for [author], who asked for it: every request of it goes out only with their session ([WrittenFor]),
 * and it fails as unauthorized, without beginning, when they are not signed in any more.
 */
suspend fun <T> NotePageRepository.writtenBy(
    author: String?,
    write: suspend () -> RepositoryResult<T>,
): RepositoryResult<T> = if (author() == author) {
    withContext(WrittenFor(author)) { write() }
} else {
    RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
}
