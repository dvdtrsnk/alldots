package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType

/**
 * Reads text copied elsewhere into blocks that are not in a note yet, for an editor that keeps formats when it pastes;
 * [NoteRanges.replace] puts them in. Their ids are empty and their indents count from the first level.
 */
object NotePastedText {

    /**
     * The blocks of [text] pasted into [into], or on their own when it is `null`. Into code go its lines as code. With
     * [keepsFormats] one line is taken as it is and several are read as Markdown ([NoteMarkdownReader]); without, only
     * the prefix of each line counts, as in [NotePaste]. A line without a prefix takes the list type of [into].
     */
    fun read(text: String, into: NoteBlock?, keepsFormats: Boolean): List<NoteBlock> {
        val lines = lines(text)
        val written = lines.dropWhile { it.isEmpty() }.dropLastWhile { it.isEmpty() }
        val inherited = into?.nextType ?: PageBlockType.TEXT
        return when {
            text.isEmpty() -> emptyList()
            into?.isCode == true -> listOf(code(lines))
            !keepsFormats -> lines.map { NotePaste.lineBlock(it, inherited, 0) { "" } }
            written.size == 1 -> listOf(NoteBlock("", PageBlockType.TEXT, runs = plainRuns(written.single())))
            else -> NoteMarkdownReader.read(written, inherited)
        }
    }

    /** The lines of [text], whichever of the ways to end a line it uses. */
    fun lines(text: String): List<String> = text.split("\r\n", "\n", "\r", "\u2028", "\u2029")

    /** Lines of code stay one block, their breaks soft. */
    internal fun code(lines: List<String>): NoteBlock {
        val runs = plainRuns(lines.joinToString("\n")).map { it.copy(code = true) }
        return NoteBlock("", PageBlockType.TEXT, runs = runs)
    }
}

/**
 * Whether the block is code and nothing else. The page model has no type for code, so this is a text block whose whole
 * text has the format, with soft breaks between its lines.
 */
val NoteBlock.isCode: Boolean
    get() = type == PageBlockType.TEXT && runs.isNotEmpty() && runs.all(InlineRun::code)
