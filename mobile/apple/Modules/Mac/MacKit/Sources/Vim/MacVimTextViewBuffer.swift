import AppKit

/// A text view whose lines are more than plain text, such as the blocks of a note.
@MainActor
public protocol MacVimTextHost: NSTextView {

    /// The buffer that edits this view with its formats.
    func makeVimBuffer() -> any MacVimBuffer
    /// Whether whole lines are selected as things of their own, which the arrows move over.
    var vimHasBlockSelection: Bool { get }
    /// Whether a list or a popover the view opened takes Escape.
    var vimEscapeBelongsToView: Bool { get }
}

/// A field that takes the keyboard only from whoever it knows, so it has to be told that the cursor enters it.
@MainActor
public protocol MacVimGuardedText: NSTextView {

    func vimTakeFocus()
}

/// The buffer of any system text view.
@MainActor
public final class MacVimTextViewBuffer {

    // MARK: - Dependencies
    private weak var view: NSTextView?

    // MARK: - Init
    public init(_ view: NSTextView) {
        self.view = view
    }

}

// MARK: - Protocol conformance
extension MacVimTextViewBuffer: MacVimBuffer {

    public var vimString: String { view?.string ?? "" }

    public var vimSelection: NSRange {
        get { view?.selectedRange() ?? NSRange(location: 0, length: 0) }
        set {
            guard let view else { return }
            view.setSelectedRange(newValue)
            view.scrollRangeToVisible(view.selectedRange())
        }
    }

    public var vimIsEditable: Bool { view?.isEditable ?? false }

    public func vimReplace(_ range: NSRange, with string: String) {
        view?.insertText(string, replacementRange: range)
    }

    public func vimVerticalMove(from index: Int, down: Bool, column: CGFloat?) -> (index: Int, column: CGFloat)? {
        guard let view, let start = Self.rect(of: index, in: view) else { return nil }
        let goal = column ?? start.minX
        let direction: CGFloat = down ? 1 : -1
        var line = down ? start.maxY + 2 : start.minY - 2
        // Spacing between paragraphs and the padding of a panel are between the lines.
        while line >= -2, line <= view.bounds.maxY + 2, abs(line - start.midY) < 600 {
            let found = view.characterIndexForInsertion(at: NSPoint(x: goal, y: line))
            if let rect = Self.rect(of: found, in: view), (rect.midY - start.midY) * direction > start.height / 2 {
                return (found, goal)
            }
            line += direction * 4
        }
        return nil
    }

    public func vimUndo() {
        view?.undoManager?.undo()
    }

    public func vimRedo() {
        view?.undoManager?.redo()
    }

    public func vimActivate() -> Bool {
        guard let view, let storage = view.textStorage else { return false }
        let caret = view.selectedRange().location
        guard caret < storage.length,
              let link = storage.attribute(.link, at: caret, effectiveRange: nil) else { return false }
        view.clicked(onLink: link, at: caret)
        return true
    }

    public func vimType(_ key: MacVimKey) {
        switch key.code {
        case .return: view?.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        case .tab: view?.doCommand(by: #selector(NSResponder.insertTab(_:)))
        case .backspace: view?.doCommand(by: #selector(NSResponder.deleteBackward(_:)))
        case .space: view?.insertText(" ", replacementRange: vimSelection)
        case .character(let character) where !key.isControl:
            view?.insertText(String(character), replacementRange: vimSelection)
        default: break
        }
    }

    // MARK: - Geometry
    /// Where the caret before the character at `index` is, in the view's coordinates.
    public static func rect(of index: Int, in view: NSTextView) -> NSRect? {
        guard let window = view.window else { return nil }
        let string = view.string as NSString
        var range = NSRange(location: min(index, string.length), length: 0)
        // The place before the first character of a wrapped line is also the end of the line above; the character
        // itself is on one line only.
        if range.location < string.length, ![10, 0x2028].contains(string.character(at: range.location)) {
            range = string.rangeOfComposedCharacterSequence(at: range.location)
        }
        let screen = view.firstRect(forCharacterRange: range, actualRange: nil)
        guard screen.height > 0 else { return nil }
        return view.convert(window.convertFromScreen(screen), from: nil)
    }
}
