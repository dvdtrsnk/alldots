package cz.alldots.app.presentation

import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NotePageBlock
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NoteStructure
import cz.alldots.app.domain.note.RestoreSubpages
import cz.alldots.app.domain.note.writtenBy
import cz.alldots.app.domain.then
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The operations on subpages, which the server performs on the written page: making a subpage out of a block,
 * copying subpages with their trees, opening one and renaming the page itself. Each first writes every waiting
 * change, so the server's blocks are the ones shown, and reads the page again afterwards.
 */
@Suppress("TooManyFunctions") // Each operation on a subpage and the steps it is made of are functions.
internal class NoteSubpageFlow(
    private val host: FlowHost<NoteEditorState, NoteEditorEffect>,
    private val store: NotePageStore,
    private val pages: NotePageRepository,
    private val newId: () -> String,
    private val undo: NoteUndo? = null,
) {
    private var job: Job? = null
    private val restore = RestoreSubpages(pages)

    /** The title the last rename not answered yet asks for. */
    private var askedTitle: String? = null

    /** The title the last rename that failed asked for, and the one it was to replace. */
    private var failedTitle: Pair<String, String>? = null

    /**
     * Makes a subpage out of the block [blockId] and opens it when the block was empty. The server's id of the block
     * comes from the summary of the page read after every change was written, and only when that lists the blocks
     * shown in their order: on a page changed elsewhere meanwhile nothing is made, and the page is shown as it is now.
     */
    fun makeSubpage(blockId: String) {
        if (store.blocks.none { it.id == blockId && it.type != PageBlockType.PAGE }) return
        working {
            val itemId = store.persisted() ?: return@working
            // The write may have merged blocks in around the chosen one.
            val shown = store.blocks
            val listed = when (val info = answer { pages.info(itemId) }) {
                is Answer.Rejected -> return@working fail(info)
                is Answer.Done -> info.value.blocks
            }
            val index = shown.indexOfFirst { it.id == blockId && it.type != PageBlockType.PAGE }
            val serverId = listed.takeIf { it.areShownAs(shown) }?.getOrNull(index)?.id ?: return@working reload()
            val made = when (val answered = answer { pages.subpageFromBlock(itemId, serverId) }) {
                is Answer.Rejected -> return@working fail(answered)
                is Answer.Done -> answered.value
            }
            if (!store.refresh()) return@working
            if (made != null && shown[index].plainText.isEmpty()) {
                host.emit(NoteEditorEffect.OpenPage(made, "", focusTitle = true))
            }
        }
    }

    private suspend fun reload() {
        if (store.refresh()) host.update { it.reloaded() }
    }

    /**
     * Copies the blocks after the last of them; a subpage is copied by the server with every page under it, and its
     * copy is then moved next to the other copies.
     */
    fun duplicate(ids: Set<String>) {
        val before = store.blocks
        val copied = before.filter { it.id in ids && it.type == PageBlockType.PAGE }.mapNotNull { it.pageId }
        val last = before.indexOfLast { it.id in ids }
        if (last < 0) return
        val local = NoteStructure.duplicate(before, ids, newId)
        store.change(local)
        working {
            store.persisted() ?: return@working
            for (pageId in copied) {
                val answered = answer { pages.duplicateSubpage(pageId) }
                if (answered is Answer.Rejected) {
                    store.refresh()
                    return@working fail(answered)
                }
            }
            if (store.refresh()) placeCopies(before, last + 1 + local.size - before.size)
        }
    }

    /**
     * Shows [next], an undone, repeated or pasted change. A subpage in it that the page does not hold any more, as its
     * block was deleted and written since, comes out of the trash: the server takes no page that names a trashed one.
     * While that write waits on the device, the server holds the subpage still, and its block goes back as it was.
     * When that fails, the whole change is taken back and [refused] is called.
     */
    fun change(next: List<NoteBlock>, isReplay: Boolean = false, refused: () -> Unit = {}) {
        val before = store.blocks
        val added = next.mapNotNull { it.pageId }.toSet() - before.mapNotNull { it.pageId }.toSet()
        // A note kept as text and a page not made yet have no subpages of their own.
        val isOwn = added.isNotEmpty() && store.itemId != null
        val trashed = if (isOwn) added - store.heldPageIds else emptySet()
        // The very list goes on unless it has to change: the history tells typing that goes on by it.
        if (trashed.isEmpty()) return store.change(next, isReplay)
        val without = next.filter { it.pageId == null || it.pageId !in trashed }
        store.change(without, isReplay)
        working {
            if (restored(trashed)) {
                place(trashed, next)
            } else {
                store.change(changedOver(without, before, store.blocks, newId), isReplay)
                refused()
            }
        }
    }

    /** Takes the subpages [pageIds] out of the trash; `false` when that failed, which is then told. */
    private suspend fun restored(pageIds: Set<String>): Boolean {
        val itemId = store.persisted() ?: return false
        val answered = answer { pages.read(itemId).then { now -> restore(pageIds, now) } }
        if (answered is Answer.Rejected) fail(answered)
        return answered is Answer.Done && (!answered.value || store.refresh(inPlace = true))
    }

    fun open(blockId: String) {
        val block = store.blocks.firstOrNull { it.id == blockId && it.type == PageBlockType.PAGE } ?: return
        val pageId = block.pageId ?: return
        store.flush()
        host.emit(NoteEditorEffect.OpenPage(pageId, block.plainText, focusTitle = false))
    }

    /**
     * Names the page. It changes no block, so editing goes on meanwhile, and it outlives the editor as a write of the
     * page does. A subpage's own title is the last of its path, as the server titles every page of notes alike.
     * [typedOver] is the title the person began to type over when the page was renamed elsewhere since; where that is
     * the one of a rename that failed and the page does not have it, the one that rename was to replace is named.
     */
    fun rename(title: String, typedOver: String? = null) {
        val itemId = store.itemId ?: return
        val own = askedTitle ?: ownTitle()
        if (!host.state.titleEditable || title == own) return
        askedTitle = title
        val author = host.scope.accountOr(pages.author())
        store.otherWrites.launch {
            val before = ownTitle()
            val began = typedOver ?: own
            val shown = failedTitle?.takeIf { it.first == began && before != began }?.second ?: began
            val renamed = answer { pages.writtenBy(author) { pages.rename(itemId, title, over = shown) } }
            if (askedTitle == title) askedTitle = null
            when (renamed) {
                is Answer.Rejected -> {
                    failedTitle = title to shown
                    host.update { it.copy(problem = NoteEditorProblem.FAILED, problemFailure = renamed.kind) }
                }
                is Answer.Done -> {
                    failedTitle = null
                    undo?.renamed(itemId, before, title, author)
                    host.update {
                        val own = it.path.lastOrNull()?.copy(title = title)
                        it.copy(title = title, path = it.path.dropLast(1) + listOfNotNull(own))
                    }
                }
            }
        }
    }

    private fun ownTitle(): String = host.state.path.lastOrNull()?.title ?: host.state.title

    /** Moves the subpage copies the server made (pages [before] did not have) to [at] among the other blocks. */
    private fun placeCopies(before: List<NoteBlock>, at: Int) {
        val known = before.mapNotNull { it.pageId }.toSet()
        val (copies, rest) = store.blocks.partition { it.type == PageBlockType.PAGE && it.pageId !in known }
        val index = at.coerceAtMost(rest.size)
        val placed = rest.take(index) + copies + rest.drop(index)
        if (placed != store.blocks) store.change(placed)
    }

    /** Puts the subpages [pageIds] where [next] has them, as the server put them back into the page if it did. */
    private fun place(pageIds: Set<String>, next: List<NoteBlock>) {
        val (restored, rest) = store.blocks.partition { it.pageId in pageIds }
        val placed = rest.toMutableList()
        next.forEachIndexed { index, block ->
            if (block.pageId !in pageIds) return@forEachIndexed
            val own = restored.firstOrNull { it.pageId == block.pageId } ?: block
            placed.add(index.coerceAtMost(placed.size), own.copy(indent = block.indent))
        }
        if (placed != store.blocks) store.change(placed, isReplay = true)
    }

    /** Runs one operation at a time, and none while the page is not shown. */
    private fun working(operation: suspend () -> Unit) {
        if (host.state.phase != NoteEditorPhase.CONTENT || job?.isActive == true) return
        host.update { it.copy(working = true) }
        job = host.scope.launch {
            operation()
            host.update { it.copy(working = false) }
        }
    }

    private fun fail(rejected: Answer.Rejected) = host.update { it.failed(rejected.kind) }
}

/** Whether these blocks of the server's summary are the blocks [shown], in their order. */
private fun List<NotePageBlock>.areShownAs(shown: List<NoteBlock>): Boolean =
    size == shown.size && zip(shown).all { (listed, block) -> listed.isShownAs(block) }
