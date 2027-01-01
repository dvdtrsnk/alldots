package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NotePageBlock
import cz.alldots.app.domain.note.NotePageInfo
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NotePathStep
import kotlinx.coroutines.CompletableDeferred

/**
 * A server of pages kept as Markdown with a version each. A replacement quoting an old version is a conflict, a
 * subpage made from a block turns it into a page block, and a copied subpage gets its block right after the original.
 * A page never written holds no blocks, as on the server, which leaves the empty block a blank page reads as out.
 */
class FakeNotePages : NotePageRepository {
    val markdown = mutableMapOf<String, String>()
    private val versions = mutableMapOf<String, Int>()
    val calls = mutableListOf<String>()

    /** The Markdown each replacement said it was edited from, in order. */
    val bases = mutableListOf<String>()

    /** The account signed in, and the author each replacement named. */
    var signedIn: String? by TestDevice::signedIn
    val authors = mutableListOf<String?>()
    var failing: String? = null

    /** The way to each page that is a subpage. */
    val paths = mutableMapOf<String, List<NotePathStep>>()

    /** When set, a replacement is written at once but answered only once it completes, as a slow server does. */
    var replaceGate: CompletableDeferred<Unit>? = null

    /** When set, a replacement waits for it before it reaches the page, as a request still on its way does. */
    var replaceHold: CompletableDeferred<Unit>? = null

    /** When set, a read takes the page at once but answers only once it completes, as a slow server does. */
    var readGate: CompletableDeferred<Unit>? = null

    /** When set, the summary of a page answers only once it completes, as a slow server does. */
    var infoGate: CompletableDeferred<Unit>? = null

    /**
     * The pages the server answers not found for, as it does for a page that was deleted and for the page of an item
     * that an app module's switch hides.
     */
    val gone = mutableSetOf<String>()

    /**
     * When set, a replacement answers what it returns for the page and the Markdown sent, instead of writing it; a
     * [PageWrite.Merged] answer becomes the page, as the server then holds the merge.
     */
    var writeAnswer: ((itemId: String, markdown: String) -> PageWrite)? = null

    /** Whether the answer to a made subpage names no page, as the made-up answer of a request that waits does. */
    var subpageUnnamed = false

    /** Whether the server cannot be reached: the device keeps what is written in [kept] and answers summaries, nothing else. */
    var offline = false
    val kept = mutableMapOf<String, String>()

    fun put(itemId: String, page: String) {
        markdown[itemId] = page
        versions[itemId] = (versions[itemId] ?: 0) + 1
    }

    private fun etag(itemId: String) = "\"v${versions[itemId] ?: 0}\""

    private fun <T> answer(call: String, value: () -> T): RepositoryResult<T> {
        calls += call
        val refused = (offline && !call.startsWith("info")) || failing?.let(call::startsWith) == true
        return if (refused) {
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        } else {
            RepositoryResult.Content(value())
        }
    }

    override suspend fun read(itemId: String): RepositoryResult<PageDocument> = heldBack() ?: document(itemId)

    private suspend fun document(itemId: String): RepositoryResult<PageDocument> {
        val page = markdown[itemId].orEmpty()
        val held = kept[itemId]
        if (held != null) return RepositoryResult.Content(PageDocument(held, etag(itemId), onServer = page))
        val document = answer("read $itemId") { PageDocument(page, etag(itemId)) }
        readGate?.await()
        return if (itemId in gone) RepositoryResult.Failure(FailureKind.NOT_FOUND) else document
    }

    override fun author(): String? = signedIn

    override suspend fun replace(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String?,
    ): RepositoryResult<PageWrite> {
        bases += base
        authors += author
        replaceHold?.await()
        return when {
            author != signedIn -> RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
            offline -> {
                kept[itemId] = markdown
                RepositoryResult.Content(PageWrite.Kept)
            }
            else -> replaced(itemId, markdown, etag).also { replaceGate?.await() }
        }
    }

    private fun replaced(itemId: String, markdown: String, etag: String): RepositoryResult<PageWrite> =
        answer("replace $itemId $etag") {
            val scripted = writeAnswer?.invoke(itemId, markdown)
            if (scripted is PageWrite.Merged) put(itemId, scripted.markdown)
            if (scripted != null) return@answer scripted
            if (etag != etag(itemId)) {
                PageWrite.Conflict
            } else {
                put(itemId, markdown)
                PageWrite.Saved(etag(itemId))
            }
        }

    override suspend fun info(itemId: String): RepositoryResult<NotePageInfo> {
        heldBack()?.let { return it }
        val summary = answer("info $itemId") {
            val listed = if (markdown[itemId].isNullOrBlank()) emptyList() else blocks(itemId)
            val summary = listed.mapIndexed { at, block -> block.listed(at) }
            NotePageInfo("Title of $itemId", summary, "2026-11-01T10:00:00Z", paths[itemId].orEmpty())
        }
        infoGate?.await()
        return if (itemId in gone) RepositoryResult.Failure(FailureKind.NOT_FOUND) else summary
    }

    override suspend fun subpageFromBlock(itemId: String, blockId: String): RepositoryResult<String?> =
        heldBack() ?: answer("subpage $itemId $blockId") {
            val index = blockId.removePrefix("s").toInt()
            val blocks = blocks(itemId).toMutableList()
            val block = blocks[index]
            blocks[index] = block.copy(
                type = PageBlockType.PAGE,
                runs = listOf(InlineRun(block.plainText)),
                pageId = "made-$index",
            )
            put(itemId, NoteDocument.markdown(blocks))
            "made-$index".takeUnless { subpageUnnamed }
        }

    override suspend fun duplicateSubpage(pageItemId: String): RepositoryResult<Unit> =
        heldBack() ?: answer("duplicate $pageItemId") {
            val itemId = markdown.keys.first { blocks(it).any { block -> block.pageId == pageItemId } }
            val blocks = blocks(itemId).toMutableList()
            val index = blocks.indexOfFirst { it.pageId == pageItemId }
            val original = blocks[index]
            blocks.add(
                index + 1,
                original.copy(runs = listOf(InlineRun(original.plainText + " (kopie)")), pageId = "$pageItemId-copy"),
            )
            put(itemId, NoteDocument.markdown(blocks))
        }

    /** Puts the blocks of the pages at the end of `p1`, as the server puts them back into the page above. */
    override suspend fun restoreSubpages(pageItemIds: List<String>): RepositoryResult<Unit> =
        heldBack() ?: answer("restore ${pageItemIds.joinToString()}") {
            val links = pageItemIds.joinToString("\n\n") { "[Restored](alldots://page/$it)" }
            put("p1", "${markdown["p1"]}\n\n$links")
        }

    /** When set, a rename is made at once but answered only once it completes, as a slow server does. */
    var renameGate: CompletableDeferred<Unit>? = null

    /** The title each rename was said to be made over. */
    val renamedOver = mutableListOf<String?>()

    override suspend fun rename(pageItemId: String, title: String, over: String?): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        renamedOver += over
        return answer("rename $pageItemId $title") { }.also { renameGate?.await() }
    }

    private fun blocks(itemId: String) = NoteDocument.read(markdown[itemId].orEmpty()) { "x" }

    private fun NoteBlock.listed(at: Int) = NotePageBlock("s$at", type, plainText, pageId)
}
