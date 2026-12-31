package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.note.NOTE_MAX_INDENT

enum class NoteEditorBlockType { TEXT, H1, H2, H3, BULLET, NUMBER, TODO, QUOTE, PAGE, TOGGLE }

enum class NoteEditorMark { BOLD, ITALIC, CODE, STRIKE, UNDERLINE }

/** A colour of text or of its highlight, from the fixed palette of the page model. */
enum class NoteEditorColor { GRAY, BROWN, ORANGE, YELLOW, GREEN, BLUE, PURPLE, PINK, RED }

enum class NoteEditorPhase { LOADING, CONTENT, ERROR }

/** A stretch of text with one formatting; `\n` in [text] is a soft line break inside the block. */
data class NoteEditorRun(
    val text: String,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val code: Boolean = false,
    val link: String? = null,
    val strike: Boolean = false,
    val underline: Boolean = false,
    val color: NoteEditorColor? = null,
    val highlight: NoteEditorColor? = null,
)

/** What a block shows in front of its text: a bullet whose glyph follows [level], or a number's [label]. */
sealed interface NoteEditorMarker {
    data class Bullet(val level: Int) : NoteEditorMarker
    data class Number(val label: String) : NoteEditorMarker
}

/**
 * One block of the note. A [NoteEditorBlockType.PAGE] block has its subpage's title in [runs] and its [pageId]. A
 * heading with [toggle] and a [NoteEditorBlockType.TOGGLE] block fold the blocks under them with a greater indent.
 * [isCode] says that the block is code and nothing else, a text block all of whose text has the format: Enter goes on
 * in it.
 */
data class NoteEditorBlock(
    val id: String,
    val type: NoteEditorBlockType,
    val indent: Int,
    val done: Boolean,
    val runs: List<NoteEditorRun>,
    val pageId: String?,
    val marker: NoteEditorMarker?,
    val toggle: Boolean = false,
    val isCode: Boolean = false,
)

/** Where the cursor goes after an edit: [offset] UTF-16 units into the text of [blockId]. */
data class NoteEditorCaret(val blockId: String, val offset: Int)

/**
 * One item on the way to a subpage, the subpage itself last. [title] is its own, empty when it has none; a page of the
 * diary names the [journalPage] it is.
 */
data class NoteEditorPathStep(
    val itemId: String,
    val title: String,
    val databaseKey: String?,
    val journalPage: JournalPageRef? = null,
)

/** Why the note shows a notice: the page changed elsewhere and was read again, or a write failed. */
enum class NoteEditorProblem { RELOADED, FAILED }

/**
 * The note editor. [title] is the page's own title (a subpage's is the text of its block in the parent).
 * [lastEditedAt] is an ISO instant, `null` for a page never written. [caret] with its [caretRequest] (counted up
 * on every move) tells the screen where to put the cursor after an edit; `null` ends editing. [caretMark] is the
 * format of what is typed next at that cursor, for a line just made code. [working] is set
 * while a subpage operation runs. [saving] is set while a change waits to be written. [maxIndent] is the deepest
 * indent a block may have. [canUndo] and [canRedo] say whether [NoteEditorAction.Undo] and [NoteEditorAction.Redo]
 * have an edit of this editor to take back or repeat. [path] leads to a subpage from its outermost item and is empty
 * for any other page.
 */
data class NoteEditorState(
    val phase: NoteEditorPhase = NoteEditorPhase.LOADING,
    val failure: FailureKind? = null,
    val title: String = "",
    val titleEditable: Boolean = false,
    val blocks: List<NoteEditorBlock> = emptyList(),
    val wordCount: Int = 0,
    val lastEditedAt: String? = null,
    val saving: Boolean = false,
    val working: Boolean = false,
    val problem: NoteEditorProblem? = null,
    val problemFailure: FailureKind? = null,
    val caret: NoteEditorCaret? = null,
    val caretRequest: Int = 0,
    val caretMark: NoteEditorMark? = null,
    val maxIndent: Int = NOTE_MAX_INDENT,
    /** The member can only read: the page takes no edit, title change or subpage. */
    val readOnly: Boolean = false,
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    val path: List<NoteEditorPathStep> = emptyList(),
    /** What a reply of Semp changed in the page, while the person looks through it. */
    val review: NoteEditorReview? = null,
)

sealed interface NoteEditorAction {
    /** An edit of the blocks held on the device. */
    sealed interface Edit : NoteEditorAction

    /** Edits of the text of a block, its formats included. */
    sealed interface Typing : Edit

    /** What a block is and how deep it stands. */
    sealed interface Structure : Edit

    /** Adds, moves and removes blocks. */
    sealed interface Arrangement : Edit

    data object Retry : NoteEditorAction

    /** Reads the page again in place, as it is shown again, unless a change of its own waits to be written. */
    data object Refresh : NoteEditorAction
    data object DismissProblem : NoteEditorAction

    /**
     * Typing: the block's text as the person left it; a Markdown prefix at the start of a text block applies, unless
     * [appliesPrefix] says that it was not just typed. [from] is the text it was typed in, for an editor that holds
     * typing back for a moment: what reached the block from elsewhere meanwhile is kept beside it. [closesMarkAt] is
     * where the cursor stands when one character was just typed, for an editor in which Markdown around a stretch of
     * text formats it with its closing mark and three back quotes make an empty text block code.
     */
    data class SetRuns(
        val blockId: String,
        val runs: List<NoteEditorRun>,
        val appliesPrefix: Boolean = true,
        val from: List<NoteEditorRun>? = null,
        val closesMarkAt: Int? = null,
    ) : Typing

    /** Enter; [folded] says whether the block is a closed toggle, which the editor alone knows. */
    data class Enter(val blockId: String, val offset: Int, val folded: Boolean = false) : Typing

    /** Adds an empty first child to an open toggle that has none. */
    data class AddChild(val blockId: String) : Typing
    data class BackspaceAtStart(val blockId: String) : Typing
    data class DeleteAtEnd(val blockId: String) : Typing
    data class CommandEnter(val blockId: String) : Typing

    /** Pastes plain [text] at the cursor; with [end], in place of the text up to there, maybe in another block. */
    data class Paste(
        val blockId: String,
        val offset: Int,
        val text: String,
        val end: NoteEditorCaret? = null,
    ) : Typing

    /**
     * Replaces [start]..[end], which may span several blocks, by [blocks]: none to delete the stretch. Their ids and
     * markers are not used and their indents count from the block of [start]. The first one joins the text before the
     * stretch and the text after it joins the last one.
     */
    data class ReplaceRange(
        val start: NoteEditorCaret,
        val end: NoteEditorCaret,
        val blocks: List<NoteEditorBlock> = emptyList(),
    ) : Arrangement

    /** Moves the text [start]..[end], which [blocks] hold as they were copied, to [target] outside of it. */
    data class MoveRange(
        val start: NoteEditorCaret,
        val end: NoteEditorCaret,
        val target: NoteEditorCaret,
        val blocks: List<NoteEditorBlock>,
    ) : Arrangement

    /**
     * Several edits as one: shown at once and taken back by one undo. Only edits of the blocks held on the device count:
     * the subpage operations and [Duplicate] of a page block are not among them.
     */
    data class Batch(val actions: List<NoteEditorAction>) : Edit

    /** Takes back the newest edit made in this editor, written or not; what came from elsewhere since is kept. */
    data object Undo : NoteEditorAction

    /** Repeats the edit taken back last. */
    data object Redo : NoteEditorAction

    /** Formats [start]..[end] of a block; an empty range inside a word formats the word. */
    data class ToggleMark(val blockId: String, val start: Int, val end: Int, val mark: NoteEditorMark) :
        Typing

    /** Colours the text of [start]..[end] of a block; `null` gives it the default colour. */
    data class SetColor(val blockId: String, val start: Int, val end: Int, val color: NoteEditorColor?) :
        Typing

    /** Highlights [start]..[end] of a block; `null` takes the highlight off. */
    data class SetHighlight(val blockId: String, val start: Int, val end: Int, val color: NoteEditorColor?) :
        Typing

    /** Takes every format and link off [start]..[end] of a block. */
    data class ClearFormat(val blockId: String, val start: Int, val end: Int) : Typing

    /** Links [start]..[end] to [address] (a scheme is added when missing), or unlinks with `null`. */
    data class SetLink(val blockId: String, val start: Int, val end: Int, val address: String?) : Typing

    /** Gives blocks [type]; a heading with [toggle] folds the blocks under it. */
    data class SetType(val blockIds: List<String>, val type: NoteEditorBlockType, val toggle: Boolean = false) :
        Structure
    data class ToggleType(val blockIds: List<String>, val type: NoteEditorBlockType) : Structure
    data class ShiftIndent(val blockIds: List<String>, val delta: Int) : Structure
    data class ToggleDone(val blockId: String) : Structure

    /** Moves the blocks before [targetIndex], each indented by [indentDelta] more levels. */
    data class Move(val blockIds: List<String>, val targetIndex: Int, val indentDelta: Int = 0) : Arrangement
    data class Duplicate(val blockIds: List<String>) : Arrangement
    data class Delete(val blockIds: List<String>) : Arrangement
    data object TapBelow : Arrangement

    /** Turns a block into a subpage titled with its text; an empty block's new subpage opens at once. */
    data class MakeSubpage(val blockId: String) : NoteEditorAction
    data class OpenPage(val blockId: String) : NoteEditorAction

    /**
     * Names the page. [shown] is the title the person began to type over, passed when the page has another one by now.
     */
    data class SetTitle(val title: String, val shown: String? = null) : NoteEditorAction

    /** Writes a waiting change now, as the screen goes away. */
    data object Flush : NoteEditorAction

    /**
     * The Markdown the owner of a note kept as text holds now, which may have changed elsewhere: shown in place unless
     * a change of the note has not reached the owner yet.
     */
    data class ShowText(val markdown: String) : NoteEditorAction
}

sealed interface NoteEditorEffect {
    /** Opens the subpage [pageId]; [focusTitle] when it was just made from an empty block. */
    data class OpenPage(val pageId: String, val title: String, val focusTitle: Boolean) : NoteEditorEffect

    /** No word around the cursor: [mark] applies to the text typed next at this place. */
    data class PendingMark(val mark: NoteEditorMark) : NoteEditorEffect

    /**
     * A note kept as text by its owner (not a page) changed; the owner saves [markdown]. [shown] is the owner's text the
     * change was typed over, when the owner has another one by now.
     */
    data class TextChanged(val markdown: String, val shown: String? = null) : NoteEditorEffect

    /**
     * The page is gone for the server, deleted or hidden because the app module that owns it was switched off: the
     * screen is to leave the stack on its own. It is the last effect: the ViewModel closes after it, and nothing of the
     * page is shown afterwards.
     */
    data object Close : NoteEditorEffect
}

/** Where a note lives: a page of an item, the page of a Journal period, or text its owner keeps and saves. */
sealed interface NoteEditorSource {
    data class Page(val itemId: String, val titleEditable: Boolean) : NoteEditorSource
    data class Journal(val kind: JournalPeriodKind, val period: String) : NoteEditorSource
    data class Text(val markdown: String) : NoteEditorSource
}
