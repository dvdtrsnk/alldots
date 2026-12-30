import Foundation

public enum NoteEditorBlockType: Equatable, Hashable, Sendable, CaseIterable {

    case text, heading1, heading2, heading3, bullet, number, todo, quote, page, toggle
}

public enum NoteEditorMark: Equatable, Hashable, Sendable, CaseIterable {

    case bold, italic, code, strike, underline
}

/// A colour of text or of its highlight, from the fixed palette of the page model.
public enum NoteEditorColor: Equatable, Hashable, Sendable, CaseIterable {

    case gray, brown, orange, yellow, green, blue, purple, pink, red
}

public enum NoteEditorPhase: Equatable, Sendable {

    case loading
    case content
    case failure(FailureKind?)
}

/// A stretch of text with one formatting; `\n` in `text` is a soft line break inside the block.
public struct NoteEditorRun: Equatable, Hashable, Sendable {

    public var text: String
    public var bold: Bool
    public var italic: Bool
    public var code: Bool
    public var link: String?
    public var strike: Bool
    public var underline: Bool
    public var color: NoteEditorColor?
    public var highlight: NoteEditorColor?

    public init(
        _ text: String,
        bold: Bool = false,
        italic: Bool = false,
        code: Bool = false,
        link: String? = nil,
        strike: Bool = false,
        underline: Bool = false,
        color: NoteEditorColor? = nil,
        highlight: NoteEditorColor? = nil
    ) {
        self.text = text
        self.bold = bold
        self.italic = italic
        self.code = code
        self.link = link
        self.strike = strike
        self.underline = underline
        self.color = color
        self.highlight = highlight
    }
}

/// What a block shows in front of its text: a bullet whose glyph follows `level`, or a number's label ("1.1.").
public enum NoteEditorMarker: Equatable, Hashable, Sendable {

    case bullet(level: Int)
    case number(String)
}

/// One block of the note. A page block has its subpage's title as its text and the subpage's `pageId`.
public struct NoteEditorBlock: Equatable, Sendable, Identifiable {

    public var id: String
    public var type: NoteEditorBlockType
    public var indent: Int
    public var done: Bool
    public var runs: [NoteEditorRun]
    public var pageId: String?
    public var marker: NoteEditorMarker?
    /// A heading that folds the blocks under it.
    public var toggle: Bool
    /// Whether the block is code and nothing else, a text block all of whose text has the format: Return goes on in it.
    public var isCode: Bool

    public init(
        id: String,
        type: NoteEditorBlockType,
        indent: Int = 0,
        done: Bool = false,
        runs: [NoteEditorRun] = [],
        pageId: String? = nil,
        marker: NoteEditorMarker? = nil,
        toggle: Bool = false,
        isCode: Bool = false
    ) {
        self.id = id
        self.type = type
        self.indent = indent
        self.done = done
        self.runs = runs
        self.pageId = pageId
        self.marker = marker
        self.toggle = toggle
        self.isCode = isCode
    }

    public var text: String { runs.map(\.text).joined() }
}

/// Where the cursor goes after an edit: `offset` UTF-16 units into the text of `blockId`.
public struct NoteEditorCaret: Equatable, Sendable {

    public var blockId: String
    public var offset: Int

    public init(blockId: String, offset: Int) {
        self.blockId = blockId
        self.offset = offset
    }
}

/// One item on the way to a subpage, the subpage itself last. `title` is its own, empty when it has none; a page of the
/// diary names the `journalPage` it is.
public struct NoteEditorPathStep: Equatable, Sendable {

    public var itemId: String
    public var title: String
    public var databaseKey: String?
    public var journalPage: JournalPageRef?

    public init(itemId: String, title: String, databaseKey: String? = nil, journalPage: JournalPageRef? = nil) {
        self.itemId = itemId
        self.title = title
        self.databaseKey = databaseKey
        self.journalPage = journalPage
    }
}

/// Why the note shows a notice: the page changed elsewhere and was read again, or a write failed.
public enum NoteEditorProblem: Equatable, Sendable {

    case reloaded
    case failed(FailureKind?)
}

/// The note editor. `caret` with its `caretRequest`, counted up on every move, tells the editor where to put the
/// cursor after an edit; a `nil` caret ends editing. `lastEditedAt` is an ISO instant.
/// A block a reply took out of the page, drawn before the block `beforeBlockId`, at the end without one.
public struct NoteEditorGhost: Equatable, Sendable, Identifiable {

    public var id: String { block.id }
    public let beforeBlockId: String?
    public let block: NoteEditorBlock

    public init(beforeBlockId: String?, block: NoteEditorBlock) {
        self.beforeBlockId = beforeBlockId
        self.block = block
    }
}

/// What a reply changed in the page: the blocks it added or rewrote, and those it took out.
public struct NoteEditorReview: Equatable, Sendable {

    public var added: Set<String>
    public var changed: Set<String>
    public var removed: [NoteEditorGhost]

    public init(added: Set<String> = [], changed: Set<String> = [], removed: [NoteEditorGhost] = []) {
        self.added = added
        self.changed = changed
        self.removed = removed
    }
}

/// What a reply did to a block.
public enum NoteReviewMark: Equatable, Sendable {

    case added, changed, removed
}

// MARK: - Review marks
extension NoteEditorReview {

    public func mark(of blockId: String) -> NoteReviewMark? {
        if added.contains(blockId) { return .added }
        return changed.contains(blockId) ? .changed : nil
    }

    public func ghosts(before blockId: String?) -> [NoteEditorGhost] {
        removed.filter { $0.beforeBlockId == blockId }
    }

    /// The first of `blocks` that is marked or has a removed one before it; nil when the only changes are at the end.
    public func firstPlace(in blocks: [NoteEditorBlock]) -> String? {
        blocks.first { mark(of: $0.id) != nil || !ghosts(before: $0.id).isEmpty }?.id
    }
}

public struct NoteEditorState: Equatable, Sendable {

    public var phase: NoteEditorPhase
    public var title: String
    public var titleEditable: Bool
    public var blocks: [NoteEditorBlock]
    public var wordCount: Int
    public var lastEditedAt: String?
    public var saving: Bool
    public var working: Bool
    public var problem: NoteEditorProblem?
    public var caret: NoteEditorCaret?
    public var caretRequest: Int
    /// The format of what is typed next where `caret` went, for a line just made code.
    public var caretMark: NoteEditorMark?
    /// The deepest indent a block may have.
    public var maxIndent: Int
    /// The member can only read the space the page is in: the page offers no edit.
    public var readOnly: Bool
    /// Whether `undo` has an edit of this editor to take back, and `redo` one to repeat.
    public var canUndo: Bool
    public var canRedo: Bool
    /// Leads to a subpage from its outermost item; empty for any other page.
    public var path: [NoteEditorPathStep]
    /// What a reply of Semp changed in the page, while the person looks through it.
    public var review: NoteEditorReview?

    public init(
        phase: NoteEditorPhase,
        title: String = "",
        titleEditable: Bool = false,
        blocks: [NoteEditorBlock] = [],
        wordCount: Int = 0,
        lastEditedAt: String? = nil,
        saving: Bool = false,
        working: Bool = false,
        problem: NoteEditorProblem? = nil,
        caret: NoteEditorCaret? = nil,
        caretRequest: Int = 0,
        caretMark: NoteEditorMark? = nil,
        maxIndent: Int,
        readOnly: Bool = false,
        canUndo: Bool = false,
        canRedo: Bool = false,
        path: [NoteEditorPathStep] = [],
        review: NoteEditorReview? = nil
    ) {
        self.phase = phase
        self.title = title
        self.titleEditable = titleEditable
        self.blocks = blocks
        self.wordCount = wordCount
        self.lastEditedAt = lastEditedAt
        self.saving = saving
        self.working = working
        self.problem = problem
        self.caret = caret
        self.caretRequest = caretRequest
        self.caretMark = caretMark
        self.maxIndent = maxIndent
        self.readOnly = readOnly
        self.canUndo = canUndo
        self.canRedo = canRedo
        self.path = path
        self.review = review
    }
}

public indirect enum NoteEditorAction: Equatable, Sendable {

    case retry
    /// Reads the page again in place, as it is shown again.
    case refresh
    case dismissProblem
    case typing(NoteEditorTyping)
    case blocks(NoteEditorBlockEdit)
    case tapBelow
    /// Names the page. `shown` is the title the person began to type over, passed when the page has another one by now.
    case setTitle(String, shown: String? = nil)
    /// Writes a waiting change now, as the editor goes away.
    case flush
    /// The Markdown the owner of a note kept as text holds now, which may have changed elsewhere: shown in place
    /// unless a change of the note has not reached the owner yet.
    case showText(String)
    /// Several edits as one, shown at once and taken back by one undo; subpage operations are not among them.
    case batch([NoteEditorAction])
    /// Takes back the newest edit made in this editor, written or not; what came from elsewhere since is kept.
    case undo
    /// Repeats the edit taken back last.
    case redo
}

/// What typing in one block does. Offsets count UTF-16 units of the block's text.
public enum NoteEditorTyping: Equatable, Sendable {

    /// The block's text as the person left it; a Markdown prefix at the start of a text block applies.
    /// `from` is the text it was typed in, when what reached the block from elsewhere since then, and is not shown yet,
    /// is to be kept beside it.
    case setRuns(blockId: String, runs: [NoteEditorRun], from: [NoteEditorRun]? = nil)
    /// The same for text whose start was not just typed: a Markdown prefix there stays text. `closesMarkAt` is where
    /// the cursor stands when one character was just typed: a closing Markdown mark there formats the stretch it ends.
    case setRunsVerbatim(
        blockId: String, runs: [NoteEditorRun], from: [NoteEditorRun]? = nil, closesMarkAt: Int? = nil
    )
    /// `folded` says whether the block is a closed toggle, which only the editor knows.
    case enter(blockId: String, offset: Int, folded: Bool = false)
    /// An empty first child for an open toggle that has none.
    case addChild(blockId: String)
    case backspaceAtStart(blockId: String)
    case deleteAtEnd(blockId: String)
    case commandEnter(blockId: String)
    /// Pastes plain text at the cursor; with `end`, in place of the text up to there, which may be in another block.
    case paste(blockId: String, offset: Int, text: String, end: NoteEditorCaret? = nil)
    /// Replaces a stretch that may span several blocks by `blocks`, none to delete it. Their ids and markers are not
    /// used and their indents count from the block of `start`. The first one joins the text before the stretch and the
    /// text after it joins the last one.
    case replaceRange(start: NoteEditorCaret, end: NoteEditorCaret, blocks: [NoteEditorBlock] = [])
    /// Moves the text `start` to `end`, which `blocks` hold as they were copied, to `target` outside of it.
    case moveRange(start: NoteEditorCaret, end: NoteEditorCaret, target: NoteEditorCaret, blocks: [NoteEditorBlock])
    /// An empty range inside a word formats the word.
    case toggleMark(blockId: String, start: Int, end: Int, mark: NoteEditorMark)
    /// `nil` gives the stretch the default colour.
    case setColor(blockId: String, start: Int, end: Int, color: NoteEditorColor?)
    /// `nil` takes the highlight off.
    case setHighlight(blockId: String, start: Int, end: Int, color: NoteEditorColor?)
    /// Takes every format and link off the stretch.
    case clearFormat(blockId: String, start: Int, end: Int)
    /// A `nil` address takes the link away.
    case setLink(blockId: String, start: Int, end: Int, address: String?)
}

/// What is done to whole blocks, by their ids.
public enum NoteEditorBlockEdit: Equatable, Sendable {

    /// A heading with `toggle` folds the blocks under it.
    case setType(blockIds: [String], type: NoteEditorBlockType, toggle: Bool = false)
    case toggleType(blockIds: [String], type: NoteEditorBlockType)
    case shiftIndent(blockIds: [String], delta: Int)
    case toggleDone(blockId: String)
    /// Moves the blocks before `targetIndex`, each indented by `indentDelta` more levels.
    case move(blockIds: [String], targetIndex: Int, indentDelta: Int = 0)
    case duplicate(blockIds: [String])
    case delete(blockIds: [String])
    case makeSubpage(blockId: String)
    case openPage(blockId: String)
}

public enum NoteEditorEffect: Equatable, Sendable {

    /// `focusTitle` when the subpage was just made from an empty block.
    case openPage(pageId: String, title: String, focusTitle: Bool)
    /// No word around the cursor: the format applies to the text typed next at this place.
    case pendingMark(NoteEditorMark)
    /// A note kept as text by its owner changed; the owner saves the Markdown. `shown` is the owner's text it was typed
    /// over, when the owner has another one by now.
    case textChanged(String, shown: String? = nil)
    /// The page is gone for the server, deleted or hidden because the app module that owns it was switched off: the
    /// screen leaves the stack on its own.
    case close
}

/// Where a note lives: a page of an item, the page of a Journal period, or Markdown its owner keeps and saves.
public enum NoteEditorSource: Equatable, Hashable, Sendable {

    case page(itemId: String, titleEditable: Bool)
    case journal(kind: JournalPeriodKind, period: String)
    case text(String)
}

public typealias NoteEditorScreenModel = ScreenModel<NoteEditorState, NoteEditorAction, NoteEditorEffect>

/// Note editor screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedNoteEditorScreenModel =
    ScriptedScreenModel<NoteEditorState, NoteEditorAction, NoteEditorEffect>
