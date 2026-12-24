import AppKit
import SwiftUI

/// The text of a message: plain, spell checked, with the quoted lines of a reply in a quiet colour. Files dropped or
/// pasted into it are attached.
struct MailTextEditor: NSViewRepresentable {

    // MARK: - Dependencies
    @Binding var text: String
    /// A new number asks for the focus.
    let focusRequests: Int
    let onEscape: (() -> Void)?
    let onFiles: (MailFileSource) -> Void

    // MARK: - NSViewRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let view = MailComposeTextView(usingTextLayoutManager: true)
        view.delegate = context.coordinator
        view.onComposed = { [weak coordinator = context.coordinator, weak view] in
            if let view { coordinator?.composed(in: view) }
        }
        view.setAccessibilityLabel(mailText("mail.compose.body"))
        view.isRichText = false
        view.allowsUndo = true
        view.isContinuousSpellCheckingEnabled = true
        view.font = .systemFont(ofSize: 14)
        view.textColor = MailComposeTextView.written
        view.drawsBackground = false
        view.textContainerInset = NSSize(width: 13, height: 12)
        view.isVerticallyResizable = true
        view.autoresizingMask = .width
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        view.textContainer?.widthTracksTextView = true
        view.write(text)
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let view = scroll.documentView as? MailComposeTextView else { return }
        view.onFiles = onFiles
        view.onEscape = onEscape
        view.isEditable = context.environment.isEnabled
        context.coordinator.show(text, in: view)
        if context.coordinator.answeredRequests != focusRequests {
            context.coordinator.answeredRequests = focusRequests
            view.takeFocus()
        }
    }

    // MARK: - Coordinator
    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {

        var parent: MailTextEditor
        var answeredRequests = 0
        /// The text of the view as the message knows it.
        private var known = ""
        /// What the message got under that text, the quote of a reply, while an input method composed a character.
        private var held = ""

        init(_ parent: MailTextEditor) {
            self.parent = parent
        }

        /// Shows `text`. While an input method composes a character the text of the view is the newer one, and writing
        /// into it would end the composition, so what was added below waits for its end.
        func show(_ text: String, in view: MailComposeTextView) {
            guard view.string != text else { return known = text }
            if view.hasMarkedText() {
                if text.hasPrefix(known) { held = String(text.dropFirst(known.count)) }
            } else {
                view.write(text)
                known = text
                held = ""
            }
        }

        /// The composition ended, also when it changed no text any more.
        func composed(in view: MailComposeTextView) {
            guard !held.isEmpty, !view.hasMarkedText() else { return }
            let text = view.string + held
            parent.text = text
            show(text, in: view)
        }

        func textDidChange(_ notification: Notification) {
            guard let view = notification.object as? MailComposeTextView else { return }
            known = view.string
            parent.text = known + held
            if !view.hasMarkedText() { view.quietQuotes(around: view.selectedRange()) }
        }
    }
}

/// A plain text view that hands files to the message instead of writing their paths.
final class MailComposeTextView: NSTextView {

    // MARK: - Properties
    /// What the person writes. `labelColor` is a third paler in a text view that lies on glass, as in the panel that
    /// creates a message.
    static let written = NSColor(Color.primary)

    var onFiles: (MailFileSource) -> Void = { _ in }
    var onEscape: (() -> Void)?
    /// An input method stopped composing a character.
    var onComposed: () -> Void = {}

    private var awaitsWindow = false

    // MARK: - Focus
    /// Takes the keyboard, once the view is in a window if it is on its way into one.
    func takeFocus() {
        awaitsWindow = window == nil
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            window?.makeFirstResponder(self)
        }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if awaitsWindow && window != nil { takeFocus() }
    }

    // MARK: - NSTextView
    override func cancelOperation(_ sender: Any?) {
        if let onEscape { onEscape() } else { super.cancelOperation(sender) }
    }

    override func unmarkText() {
        super.unmarkText()
        // The input method may still be inserting what it composed.
        DispatchQueue.main.async { [weak self] in self?.onComposed() }
    }

    override func paste(_ sender: Any?) {
        if let files = MailFileSource(.general) { onFiles(files) } else { pasteAsPlainText(sender) }
    }

    override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(paste(_:)) && isEditable && MailFileSource.isOn(.general) { return true }
        return super.validateUserInterfaceItem(item)
    }

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        MailFileSource.isOn(sender.draggingPasteboard) ? .copy : super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
        MailFileSource.isOn(sender.draggingPasteboard) ? .copy : super.draggingUpdated(sender)
    }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        guard let files = MailFileSource(sender.draggingPasteboard) else {
            return super.performDragOperation(sender)
        }
        onFiles(files)
        return true
    }

    // MARK: - Text
    /// Shows `text` with the caret before it, because a reply is written over what it quotes, or where it is when the
    /// text only grew under what is written.
    func write(_ text: String) {
        let caret = text.hasPrefix(string) ? selectedRange() : NSRange(location: 0, length: 0)
        string = text
        setSelectedRange(caret)
        quietQuotes()
    }

    /// Colours the lines that start with `>`, all of them or those of the paragraphs around `range`.
    func quietQuotes(around range: NSRange? = nil) {
        guard let storage = textStorage else { return }
        let text = storage.string as NSString
        let paragraphs = range.map { text.paragraphRange(for: $0) } ?? NSRange(location: 0, length: text.length)
        storage.beginEditing()
        text.enumerateSubstrings(in: paragraphs, options: .byParagraphs) { line, lineRange, _, _ in
            let color: NSColor = line?.hasPrefix(">") == true ? .secondaryLabelColor : Self.written
            storage.addAttribute(.foregroundColor, value: color, range: lineRange)
        }
        storage.endEditing()
        typingAttributes[.foregroundColor] = Self.written
    }
}
