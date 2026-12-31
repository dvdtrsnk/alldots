import AppKit
import DesignSystem
import MacKit
import SwiftUI

/// A field that grows with its lines and has no frame of its own: a title, a note or a time. It tells its owner of
/// Return, Escape, Tab and the arrows, which a SwiftUI field on a Mac keeps for itself.
struct WritingField: NSViewRepresentable {

    // MARK: - Style
    struct Style: Equatable {

        var size: CGFloat = 13
        var weight = NSFont.Weight.regular
        var color = MacColors.text
        var isStruckThrough = false
        var alignment = NSTextAlignment.natural
        var hasDigitsOfOneWidth = false
        /// The width of the placeholder for a field that is as wide as its text; nil fills the width it is offered.
        var hugsText = false
        /// Whether the text is prose, whose spelling the system checks and corrects. In a title, a name, a search or a
        /// time a correction would put another word into what the person wrote.
        var isProse = false

        var font: NSFont {
            hasDigitsOfOneWidth
                ? .monospacedDigitSystemFont(ofSize: size, weight: weight)
                : .systemFont(ofSize: size, weight: weight)
        }
    }

    // MARK: - Keys
    /// What the field does with the keys that end or leave it. One that is nil keeps its usual meaning.
    struct Keys {

        /// Return; a field without it breaks the line.
        var onReturn: (() -> Void)?
        var onCommandReturn: (() -> Void)?
        var onEscape: (() -> Void)?
        /// Tab, or with `true` ⇧Tab; answers whether it was used.
        var onTab: ((Bool) -> Bool)?
        /// An arrow up (-1) or down (1); answers whether it was used.
        var onArrow: ((Int) -> Bool)?
    }

    // MARK: - Dependencies
    @Binding var text: String
    let placeholder: String
    var style = Style()
    @Binding var isFocused: Bool
    var keys = Keys()
    /// Selects the whole text when the field takes the keyboard.
    var selectsAll = false
    /// What the field is called when its placeholder does not say it.
    var label: String?
    let identifier: String

    // MARK: - NSViewRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> WritingTextView {
        let view = WritingTextView.make()
        view.delegate = context.coordinator
        view.string = text
        view.onFocus = { [coordinator = context.coordinator] in coordinator.focusChanged(to: $0) }
        view.onCommandReturn = { [coordinator = context.coordinator] in coordinator.commandReturn() }
        return view
    }

    func updateNSView(_ view: WritingTextView, context: Context) {
        context.coordinator.parent = self
        view.apply(style, placeholder: placeholder)
        view.selectsAllOnFocus = selectsAll
        view.setAccessibilityIdentifier(identifier)
        view.setAccessibilityLabel(label ?? placeholder)
        view.isEditable = context.environment.isEnabled
        // Replacing the text would end what an input method is composing.
        if view.string != text, !view.hasMarkedText() { view.replaceText(text) }
        if let focused = context.coordinator.focus.order(owner: isFocused, field: view.isFocused) {
            view.setFocus(focused)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: WritingTextView, context: Context) -> CGSize? {
        let natural = nsView.size(within: .greatestFiniteMagnitude)
        guard !style.hugsText else { return natural }
        let width = proposal.width.map { $0.isFinite ? $0 : natural.width } ?? natural.width
        return CGSize(width: width, height: nsView.size(within: max(width, 1)).height)
    }
}

// MARK: - Focus
/// Who moves the keyboard when a field and its owner say different things. Each hears of the other a moment later, so
/// only a wish that is new counts. What the owner still says after the field lost the keyboard by itself, as when its
/// page goes behind another one, is no wish: answering it would take the keyboard back, and the two would go on
/// correcting each other without end.
struct FocusAgreement {

    /// What the owner last asked for or was told.
    private var known = false

    /// What the field is to do about the keyboard, nil for nothing.
    mutating func order(owner: Bool, field: Bool) -> Bool? {
        guard owner != known else { return nil }
        known = owner
        return owner == field ? nil : owner
    }

    /// The owner was told what became of the keyboard.
    mutating func told(_ focused: Bool) { known = focused }
}

// MARK: - Coordinator
extension WritingField {

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {

        // MARK: - Properties
        var parent: WritingField
        var focus = FocusAgreement()
        /// The typing of a field is undone in the field; the changes it makes are the app's to undo.
        private let undo = UndoManager()

        // MARK: - Init
        init(_ parent: WritingField) {
            self.parent = parent
        }

        // MARK: - Methods
        func focusChanged(to focused: Bool) {
            guard parent.isFocused != focused else { return }
            // The keyboard also moves while SwiftUI updates, when no state may change.
            Task { @MainActor in
                focus.told(focused)
                parent.isFocused = focused
            }
        }

        func commandReturn() -> Bool {
            guard let action = parent.keys.onCommandReturn else { return false }
            action()
            return true
        }

        // MARK: - NSTextViewDelegate
        func textDidChange(_ notification: Notification) {
            guard let view = notification.object as? WritingTextView else { return }
            let typed = view.string
            if parent.keys.onReturn != nil, typed.contains(where: \.isNewline), !view.hasMarkedText() {
                view.replaceText(SingleLineEdit(from: parent.text, to: typed).text)
            }
            parent.text = view.string
            view.invalidateIntrinsicContentSize()
        }

        func undoManager(for view: NSTextView) -> UndoManager? { undo }

        func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            let keys = parent.keys
            switch selector {
            case #selector(NSResponder.insertNewline(_:)):
                guard let onReturn = keys.onReturn else { return false }
                onReturn()
            case #selector(NSResponder.cancelOperation(_:)):
                guard let onEscape = keys.onEscape else { return false }
                onEscape()
            case #selector(NSResponder.insertTab(_:)): return keys.onTab?(false) ?? moveOn(textView, back: false)
            case #selector(NSResponder.insertBacktab(_:)): return keys.onTab?(true) ?? moveOn(textView, back: true)
            case #selector(NSResponder.moveUp(_:)): return keys.onArrow?(-1) ?? false
            case #selector(NSResponder.moveDown(_:)): return keys.onArrow?(1) ?? false
            default: return false
            }
            return true
        }

        /// A tab is never part of the text; it moves the keyboard on.
        private func moveOn(_ view: NSTextView, back: Bool) -> Bool {
            if back { view.window?.selectPreviousKeyView(nil) } else { view.window?.selectNextKeyView(nil) }
            return true
        }
    }
}

/// The text view of a `WritingField`: it draws the placeholder and tells of its focus.
final class WritingTextView: NSTextView {

    // MARK: - Properties
    var onFocus: ((Bool) -> Void)?
    var onCommandReturn: (() -> Bool)?
    var selectsAllOnFocus = false
    private(set) var isFocused = false
    /// Whether the field was clicked since it took the keyboard.
    private var hadClick = false
    private var wantsFocus = false
    private var placeholder = ""
    private var style = WritingField.Style()
    private var isStyled = false

    // MARK: - Making
    static func make() -> WritingTextView {
        let storage = NSTextStorage()
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        let view = WritingTextView(frame: .zero, textContainer: container)
        container.lineFragmentPadding = 0
        container.widthTracksTextView = true
        view.textContainerInset = .zero
        view.drawsBackground = false
        view.isRichText = false
        view.importsGraphics = false
        view.allowsUndo = true
        view.isVerticallyResizable = false
        view.isAutomaticQuoteSubstitutionEnabled = false
        view.isAutomaticDashSubstitutionEnabled = false
        view.setAccessibilityRole(.textField)
        return view
    }

    // MARK: - Methods
    func apply(_ style: WritingField.Style, placeholder: String) {
        if self.placeholder != placeholder {
            self.placeholder = placeholder
            needsDisplay = true
        }
        guard self.style != style || !isStyled else { return }
        isStyled = true
        self.style = style
        font = style.font
        isContinuousSpellCheckingEnabled = style.isProse
        isAutomaticSpellingCorrectionEnabled = style.isProse && NSSpellChecker.isAutomaticSpellingCorrectionEnabled
        isAutomaticTextCompletionEnabled = style.isProse
        isAutomaticTextReplacementEnabled = style.isProse && NSSpellChecker.isAutomaticTextReplacementEnabled
        textColor = style.color
        alignment = style.alignment
        typingAttributes = attributes
        textStorage?.setAttributes(attributes, range: NSRange(location: 0, length: string.utf16.count))
        invalidateIntrinsicContentSize()
    }

    /// Shows `text`, with the caret where it was as far as the text reaches.
    func replaceText(_ text: String) {
        let caret = min(selectedRange().location, text.utf16.count)
        string = text
        textStorage?.setAttributes(attributes, range: NSRange(location: 0, length: text.utf16.count))
        setSelectedRange(NSRange(location: caret, length: 0))
        undoManager?.removeAllActions(withTarget: textStorage as Any)
        needsDisplay = true
        invalidateIntrinsicContentSize()
    }

    func setFocus(_ focused: Bool) {
        wantsFocus = focused
        guard window != nil else { return }
        Task { @MainActor in self.takeWantedFocus() }
    }

    /// The size of the text, or of the placeholder of an empty field, wrapped at `width`.
    func size(within width: CGFloat) -> CGSize {
        let shown = string.isEmpty ? (placeholder.isEmpty ? " " : placeholder) : string
        // A last empty line has no height of its own.
        let measured = shown.last?.isNewline == true ? shown + " " : shown
        let bounds = NSAttributedString(string: measured, attributes: attributes).boundingRect(
            with: NSSize(width: width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        return CGSize(width: ceil(bounds.width) + 1, height: ceil(bounds.height))
    }

    // MARK: - NSTextView
    override var intrinsicContentSize: NSSize {
        NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil, wantsFocus { setFocus(true) }
    }

    override func setAccessibilityFocused(_ focused: Bool) { setFocus(focused) }

    override func becomeFirstResponder() -> Bool {
        guard mayTakeFocus, super.becomeFirstResponder() else { return false }
        isFocused = true
        if selectsAllOnFocus { selectAll(nil) }
        onFocus?(true)
        needsDisplay = true
        return true
    }

    override func resignFirstResponder() -> Bool {
        // Before the field is left: afterwards the caret would show again.
        setSelectedRange(NSRange(location: string.utf16.count, length: 0))
        guard super.resignFirstResponder() else { return false }
        isFocused = false
        wantsFocus = false
        hadClick = false
        onFocus?(false)
        needsDisplay = true
        return true
    }

    /// The first click into a field that selects its text on focus only does that; its caret would undo the selection.
    override func mouseDown(with event: NSEvent) {
        // The window gives the field the keyboard before the click.
        guard selectsAllOnFocus, !hadClick else { return super.mouseDown(with: event) }
        hadClick = true
        selectAll(nil)
    }

    override func keyDown(with event: NSEvent) {
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        if isReturn, event.modifierFlags.contains(.command), onCommandReturn?() == true { return }
        super.keyDown(with: event)
    }

    override func paste(_ sender: Any?) { pasteAsPlainText(sender) }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard string.isEmpty, !hasMarkedText(), !placeholder.isEmpty else { return }
        var faint = attributes
        faint[.foregroundColor] = NSColor.placeholderTextColor
        faint[.strikethroughStyle] = nil
        placeholder.draw(in: bounds, withAttributes: faint)
    }
}

// MARK: - Protocol conformance
extension WritingTextView: MacVimGuardedText {

    /// The keyboard moving on, so the field takes it as it does from Tab.
    func vimTakeFocus() {
        wantsFocus = true
        window?.makeFirstResponder(self)
    }
}

// MARK: - Private
private extension WritingTextView {

    var attributes: [NSAttributedString.Key: Any] {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = style.alignment
        var attributes: [NSAttributedString.Key: Any] = [
            .font: style.font, .foregroundColor: style.color, .paragraphStyle: paragraph
        ]
        if style.isStruckThrough { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return attributes
    }

    /// Only a click, the keyboard moving on and the owner give the field the keyboard. A window that is key again,
    /// as after a popover closed, would otherwise hand it to a field the person has left.
    var mayTakeFocus: Bool {
        if wantsFocus { return true }
        guard let event = NSApp.currentEvent else { return false }
        switch event.type {
        case .leftMouseDown, .rightMouseDown: return true
        case .keyDown: return event.keyCode == 48
        default: return false
        }
    }

    func takeWantedFocus() {
        guard let window, wantsFocus != isFocused else { return }
        window.makeFirstResponder(wantsFocus ? self : nil)
    }
}
