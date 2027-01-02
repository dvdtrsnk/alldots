package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.ListPlaces
import cz.alldots.app.domain.NumberedLines
import cz.alldots.app.domain.PageBlock
import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.PageMarkdown
import cz.alldots.app.domain.PageMarkdownWriter

/** The deepest indent a block takes (docs/adr/2026-10-28-block-model-for-page-documents.md). */
const val NOTE_MAX_INDENT = 5

/**
 * One block of a note as the editor holds it. [id] is local to the editor: the server pairs blocks by content when a
 * page is replaced, so it never sees these ids. [preservedType] is the type key of a block another client wrote with
 * a type this app does not know; the block shows as text and keeps its key when written back unchanged.
 */
data class NoteBlock(
    val id: String,
    val type: PageBlockType,
    val indent: Int = 0,
    val done: Boolean = false,
    val runs: List<InlineRun> = emptyList(),
    val pageId: String? = null,
    val preservedType: String? = null,
    /** A heading that folds the blocks under it (a toggle heading). */
    val toggle: Boolean = false,
) {
    val plainText: String get() = runs.joinToString("") { it.text }

    /** Whether the block is a list item. */
    val isList: Boolean get() = PageMarkdownWriter.isList(type)

    /** The type a block made by Enter or a pasted line after this one gets: a list item's or a toggle's own. */
    val nextType: PageBlockType get() = if (isList || type == PageBlockType.TOGGLE) type else PageBlockType.TEXT
}

/** Where the text cursor is: in [blockId], [offset] UTF-16 units from the start of its text. */
data class NoteCaret(val blockId: String, val offset: Int)

/** The blocks after an edit and where the cursor goes; a `null` [caret] ends editing. */
data class NoteChange(val blocks: List<NoteBlock>, val caret: NoteCaret?)

/**
 * The Markdown lines each block of a read note came from. [NoteDocument.markdown] writes a block that no edit changed
 * with these lines, so what this app does not model (a color key it does not know) stays as the server wrote it, and
 * only changed blocks are written anew. In a kept line it changes at most what its new place asks for: the number of an
 * item or the dot after the number of a text. An item, changed or not, keeps the number it was read with only while
 * that is its place in its list.
 */
class NoteSource internal constructor(private val kept: Map<String, Pair<NoteBlock, List<String>>>) {

    /** The lines [block] was read from, or `null` when it was changed, added or never read. */
    internal fun linesOf(block: NoteBlock): List<String>? = kept[block.id]?.takeIf { it.first == block }?.second

    /** The number the item [block] was read with, or `null` when it was not read as an item. */
    internal fun numberOf(block: NoteBlock): String? {
        val (read, lines) = kept[block.id] ?: return null
        return if (read.type == PageBlockType.NUMBER) NumberedLines.of(lines.last())?.number else null
    }

    /** The lines of the blocks of both, for blocks read with distinct ids from two notes. */
    internal operator fun plus(other: NoteSource): NoteSource = NoteSource(kept + other.kept)

    /** The same lines for blocks whose ids [ids] renames. */
    internal fun renamed(ids: Map<String, String>): NoteSource = NoteSource(
        kept.entries.associate { (id, read) ->
            val renamed = ids[id] ?: id
            renamed to (read.first.copy(id = renamed) to read.second)
        },
    )

    companion object {
        /** No block read: every block is written from its model. */
        val NONE = NoteSource(emptyMap())
    }
}

/** A note read from its Markdown: the normalized [blocks] and the lines they came from. */
data class NoteRead(val blocks: List<NoteBlock>, val source: NoteSource)

/** Reading, normalizing and writing a note's blocks. Reading writes nothing back. */
object NoteDocument {

    /** The blocks of the canonical Markdown [markdown], normalized; never empty. */
    fun read(markdown: String, newId: () -> String): List<NoteBlock> = parse(markdown, newId).blocks

    /**
     * The blocks of [markdown] as [read] gives them, with the lines of each block that normalizing left as it was
     * (a block normalizing changed has to be written anew).
     */
    fun parse(markdown: String, newId: () -> String): NoteRead {
        val lines = markdown.split("\n").map { it.removeSuffix("\r") }
        val parsed = PageMarkdown.parse(markdown)
        val read = parsed.map { it.toNoteBlock(newId()) }
        val blocks = normalize(read, newId)
        val kept = parsed.indices
            .filter { read[it] == blocks.getOrNull(it) }
            .associate { read[it].id to (read[it] to lines.subList(parsed[it].firstLine, parsed[it].lastLine + 1)) }
        return NoteRead(blocks, NoteSource(kept))
    }

    /**
     * The blocks as the editor may hold them: at least one block, indents within 0 to [NOTE_MAX_INDENT], `done` only
     * on a to-do, a page id only on a page block, a page block only with a page id and a toggle only on a heading.
     */
    fun normalize(blocks: List<NoteBlock>, newId: () -> String): List<NoteBlock> {
        val fitted = blocks.map { block ->
            val isPage = block.type == PageBlockType.PAGE && !block.pageId.isNullOrEmpty()
            val type = if (block.type == PageBlockType.PAGE && !isPage) PageBlockType.TEXT else block.type
            block.copy(
                type = type,
                indent = block.indent.coerceIn(0, NOTE_MAX_INDENT),
                done = block.done && type == PageBlockType.TODO,
                pageId = block.pageId.takeIf { isPage },
                toggle = block.toggle && PageMarkdownWriter.isHeading(type),
            )
        }
        return fitted.ifEmpty { listOf(NoteBlock(newId(), PageBlockType.TEXT)) }
    }

    /**
     * The canonical Markdown of [blocks]: a blank line between blocks, none between list items in a row. A block
     * [source] read and no edit changed keeps the lines it was read from, except for what keeps an item an item and a
     * text a text at the place the block has here:
     * - An item has the number it was read with while that is its place in its list, otherwise `1`; its text may have
     *   been edited.
     * - A kept line of any other block that would be read as an item here has the dot after its number escaped.
     * Every other block is written from its model, in a text its owner keeps ([isOwnerText]) with the dates as typed
     * ([PageMarkdownWriter.contentLine]).
     */
    fun markdown(
        blocks: List<NoteBlock>,
        source: NoteSource = NoteSource.NONE,
        isOwnerText: Boolean = false,
    ): String {
        val lines = mutableListOf<String>()
        val places = ListPlaces()
        var previousWasList = false
        for (block in blocks) {
            if (lines.isNotEmpty() && !(block.isList && previousWasList)) lines += ""
            val own = source.linesOf(block) ?: PageMarkdownWriter.blockLines(block.toPageBlock(), isOwnerText)
            lines += own.dropLast(1) + lineAt(places, block, own.last(), source.numberOf(block))
            places.add(block.type, block.indent)
            previousWasList = block.isList
        }
        return lines.joinToString("\n")
    }

    /** The last line of [block] as [line] says it, for the next place of [places]; [number] is the one it was read with. */
    private fun lineAt(places: ListPlaces, block: NoteBlock, line: String, number: String?): String {
        if (block.type == PageBlockType.NUMBER) {
            return NumberedLines.renumbered(line, places.numberFor(number, block.indent))
        }
        val isItem = NumberedLines.of(line)?.let { places.takes(it, NumberedLines.indentOf(line)) } == true
        return if (isItem) NumberedLines.escaped(line) else line
    }

    /** The subpages the Markdown [markdown] has blocks of. */
    fun pageIds(markdown: String): Set<String> = PageMarkdown.parse(markdown).mapNotNull { it.pageId }.toSet()

    /** [markdown] without the blocks that are the subpages [pageIds], the other blocks as they are written there. */
    fun withoutSubpages(markdown: String, pageIds: Set<String>): String {
        var made = 0
        val read = parse(markdown) { "b${made++}" }
        return markdown(read.blocks.filterNot { it.pageId in pageIds }, read.source)
    }

    /** How many words the note has, its subpage captions included. */
    fun wordCount(blocks: List<NoteBlock>): Int =
        blocks.sumOf { block -> block.plainText.split(WORD_GAP).count { it.isNotEmpty() } }

    /** Whether the note holds nothing but one empty text block. */
    fun isBlank(blocks: List<NoteBlock>): Boolean =
        blocks.size == 1 && blocks.first().type == PageBlockType.TEXT && blocks.first().plainText.isEmpty()

    private val WORD_GAP = Regex("\\s+")
}

private fun PageBlock.toNoteBlock(id: String) =
    NoteBlock(id, type, indent, done, runs, pageId, preservedType, toggle = toggle)

private fun NoteBlock.toPageBlock() = PageBlock(
    type = type,
    indent = indent,
    done = done,
    runs = runs.filter { it.text.isNotEmpty() },
    pageId = pageId,
    firstLine = 0,
    lastLine = 0,
    preservedType = preservedType,
    toggle = toggle,
)
