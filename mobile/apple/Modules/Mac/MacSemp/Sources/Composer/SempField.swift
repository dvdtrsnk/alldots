import AppKit
import MacKit
import SwiftUI

/// A field that grows with its text up to `maxHeight` and scrolls beyond it: the message being written and a part of
/// the instructions of an agent. SwiftUI's text editor can neither tell Return from ⇧Return nor say how tall its text
/// is.
struct SempField: NSViewRepresentable {

    // MARK: - Key
    /// A key the field hands over, whose handler answers whether it used it.
    enum Key {

        case submit
        case previous
        case next
        case escape
    }

    // MARK: - Dependencies
    @Binding var text: String
    let placeholder: String
    let identifier: String
    var fontSize: CGFloat = 14
    var minHeight: CGFloat = 0
    var maxHeight: CGFloat = 200
    /// Whether the page of the field is in front; a field that goes behind another page lets go of the keyboard.
    var isActive = true
    /// Asks for the focus whenever it changes to another number than 0.
    var focus = 0
    /// Takes the focus and starts the dictation of the system whenever it changes.
    var dictation = 0
    var onKey: (@MainActor (Key) -> Bool)?
    var onFocusChange: @MainActor (Bool) -> Void = { _ in }

    // MARK: - NSViewRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> SempFieldScrollView {
        let view = SempFieldScrollView()
        view.field.delegate = context.coordinator
        view.field.string = text
        view.field.setAccessibilityIdentifier(identifier)
        return view
    }

    func updateNSView(_ view: SempFieldScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        let field = view.field
        field.placeholder = placeholder
        field.setAccessibilityPlaceholderValue(placeholder)
        field.apply(size: fontSize)
        field.onFocusChange = onFocusChange
        field.onEscape = { _ = onKey?(.escape) }
        if field.string != text, !field.hasMarkedText() {
            coordinator.isReplacing = true
            field.replaceText(with: text)
            coordinator.isReplacing = false
        }
        if coordinator.isActive, !isActive { Task { field.releaseFocus() } }
        coordinator.isActive = isActive
        let wantsFocus = coordinator.focus != focus && focus != 0
        let wantsDictation = coordinator.dictation != dictation
        coordinator.focus = focus
        coordinator.dictation = dictation
        guard wantsFocus || wantsDictation else { return }
        // Not within the update: the focus changes the state of the views that gain and lose it.
        Task {
            field.takeFocus()
            // What Edit > Start Dictation sends.
            if wantsDictation { NSApp.sendAction(Selector(("startDictation:")), to: nil, from: nil) }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: SempFieldScrollView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        let height = nsView.field.height(fitting: width)
        return CGSize(width: width, height: min(max(height, minHeight), maxHeight))
    }

    // MARK: - Coordinator
    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {

        var parent: SempField
        var isActive = true
        var focus = 0
        var dictation = 0
        /// While the text is replaced from outside, which knows it already.
        var isReplacing = false

        init(_ parent: SempField) {
            self.parent = parent
        }

        func textDidChange(_ notification: Notification) {
            guard !isReplacing, let field = notification.object as? NSTextView else { return }
            parent.text = field.string
        }

        func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            guard let onKey = parent.onKey else { return false }
            switch selector {
            case #selector(NSResponder.insertNewline):
                let held = NSApp.currentEvent?.modifierFlags ?? []
                guard held.isDisjoint(with: [.shift, .option]) else {
                    textView.insertNewlineIgnoringFieldEditor(nil)
                    return true
                }
                return onKey(.submit)
            case #selector(NSResponder.moveUp):
                return textView.isCaretOnFirstLine && onKey(.previous)
            case #selector(NSResponder.moveDown):
                return textView.isCaretOnLastLine && onKey(.next)
            default: return false
            }
        }
    }
}

/// The scroll view around the field, without a frame or a background of its own.
final class SempFieldScrollView: NSScrollView {

    // MARK: - Properties
    let field = SempFieldTextView()

    // MARK: - Init
    init() {
        super.init(frame: .zero)
        drawsBackground = false
        borderType = .noBorder
        hasVerticalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        verticalScrollElasticity = .none
        documentView = field
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override func layout() {
        super.layout()
        field.minSize = NSSize(width: 0, height: contentSize.height)
        let height = field.height(fitting: contentSize.width)
        field.setFrameSize(NSSize(width: contentSize.width, height: max(height, contentSize.height)))
        // A text that has just got room for all its lines may still be scrolled to the last one.
        if height <= contentSize.height { contentView.scroll(to: .zero) }
    }

    /// A field whose whole text shows leaves the wheel to the page around it.
    override func scrollWheel(with event: NSEvent) {
        if field.frame.height > contentSize.height + 1 { super.scrollWheel(with: event) } else {
            nextResponder?.scrollWheel(with: event)
        }
    }
}

final class SempFieldTextView: NSTextView {

    // MARK: - Properties
    var placeholder = "" {
        didSet { if placeholder != oldValue { needsDisplay = true } }
    }
    var onFocusChange: @MainActor (Bool) -> Void = { _ in }
    var onEscape: @MainActor () -> Void = {}
    private var size: CGFloat = 0
    private var wantsFocus = false

    // MARK: - Init
    init() {
        let storage = NSTextStorage()
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = true
        storage.addLayoutManager(manager)
        manager.addTextContainer(container)
        super.init(frame: .zero, textContainer: container)
        isRichText = false
        importsGraphics = false
        allowsUndo = true
        drawsBackground = false
        textContainerInset = .zero
        isVerticallyResizable = true
        isHorizontallyResizable = false
        maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        autoresizingMask = [.width]
        isContinuousSpellCheckingEnabled = true
        // Return sends the text, so nothing may be offered or changed in it at that moment.
        isAutomaticSpellingCorrectionEnabled = false
        isAutomaticTextCompletionEnabled = false
        inlinePredictionType = .no
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Methods
    func apply(size: CGFloat) {
        guard self.size != size else { return }
        self.size = size
        let style = NSMutableParagraphStyle()
        style.lineSpacing = size * 0.2
        font = .systemFont(ofSize: size)
        textColor = MacColors.text
        defaultParagraphStyle = style
        typingAttributes = attributes
        textStorage?.setAttributes(attributes, range: NSRange(location: 0, length: textStorage?.length ?? 0))
    }

    /// Replaces the whole text as one step of undo, with the caret at its end.
    func replaceText(with text: String) {
        let all = NSRange(location: 0, length: (string as NSString).length)
        guard shouldChangeText(in: all, replacementString: text) else { return }
        textStorage?.replaceCharacters(in: all, with: NSAttributedString(string: text, attributes: attributes))
        didChangeText()
        setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
        scrollRangeToVisible(selectedRange())
    }

    func height(fitting width: CGFloat) -> CGFloat {
        guard let layoutManager, let textContainer else { return 0 }
        if textContainer.size.width != width {
            textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude)
        }
        layoutManager.ensureLayout(for: textContainer)
        let line = layoutManager.defaultLineHeight(for: .systemFont(ofSize: size))
        return ceil(max(layoutManager.usedRect(for: textContainer).maxY, line))
    }

    /// Takes the focus now, or as soon as the field is in a window.
    func takeFocus() {
        guard let window else { return wantsFocus = true }
        wantsFocus = false
        window.makeFirstResponder(self)
    }

    /// Lets go of the keyboard, unless somebody else has it already.
    func releaseFocus() {
        wantsFocus = false
        if window?.firstResponder === self { window?.makeFirstResponder(nil) }
    }

    // MARK: - NSView
    /// The field takes no drops, not even of text: an object of the app dropped on it goes to the page under it, which
    /// attaches it, and would otherwise arrive as its title.
    override func updateDragTypeRegistration() { unregisterDraggedTypes() }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard wantsFocus, window != nil else { return }
        Task { [weak self] in
            if self?.wantsFocus == true { self?.takeFocus() }
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard string.isEmpty, !hasMarkedText() else { return }
        var attributes = attributes
        attributes[.foregroundColor] = NSColor.placeholderTextColor
        (placeholder as NSString).draw(
            with: bounds, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: attributes
        )
    }

    /// Escape, which a text view otherwise answers with a list of words that complete the last one.
    override func complete(_ sender: Any?) { onEscape() }

    override func cancelOperation(_ sender: Any?) { onEscape() }

    override func becomeFirstResponder() -> Bool {
        defer { onFocusChange(true) }
        return super.becomeFirstResponder()
    }

    override func resignFirstResponder() -> Bool {
        defer { onFocusChange(false) }
        return super.resignFirstResponder()
    }

    // MARK: - Private
    private var attributes: [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = size * 0.2
        return [.font: NSFont.systemFont(ofSize: size), .foregroundColor: MacColors.text, .paragraphStyle: style]
    }
}

// MARK: - Caret
private extension NSTextView {

    var isCaretOnFirstLine: Bool { lineRect(at: 0)?.minY == caretLine?.minY }

    var isCaretOnLastLine: Bool { lineRect(at: (string as NSString).length)?.minY == caretLine?.minY }

    var caretLine: NSRect? { selectedRange().length == 0 ? lineRect(at: selectedRange().location) : nil }

    /// The line the character `index` is on, the empty last line included.
    func lineRect(at index: Int) -> NSRect? {
        guard let layoutManager else { return nil }
        guard index < (string as NSString).length else {
            if layoutManager.extraLineFragmentTextContainer != nil { return layoutManager.extraLineFragmentRect }
            guard index > 0 else { return .zero }
            return lineRect(at: index - 1)
        }
        return layoutManager.lineFragmentRect(
            forGlyphAt: layoutManager.glyphIndexForCharacter(at: index), effectiveRange: nil
        )
    }
}
