import AppKit
import SwiftUI

/// The field that searches or filters what is below it: the system's search field, as wide as its place. `focused(_:)`,
/// `onKeyPress` and `onExitCommand` go on it as on a `TextField`. Return calls `onSubmit`, since the modifier of that
/// name does not reach an AppKit view.
public struct MacSearchField: View {

    // MARK: - Dependencies
    @Binding private var text: String
    private let prompt: String
    private let onSubmit: (@MainActor () -> Void)?

    // MARK: - Init
    public init(text: Binding<String>, prompt: String, onSubmit: (@MainActor () -> Void)? = nil) {
        _text = text
        self.prompt = prompt
        self.onSubmit = onSubmit
    }

    // MARK: - Body
    public var body: some View {
        SystemSearchField(text: $text, prompt: prompt, onSubmit: onSubmit).controlSize(.large)
    }
}

private struct SystemSearchField: NSViewRepresentable {

    @Binding var text: String
    let prompt: String
    let onSubmit: (@MainActor () -> Void)?

    func makeCoordinator() -> MacSearchFieldCoordinator { MacSearchFieldCoordinator() }

    func makeNSView(context: Context) -> NSSearchField {
        let field = NSSearchField()
        field.delegate = context.coordinator
        return field
    }

    func updateNSView(_ field: NSSearchField, context: Context) {
        context.coordinator.onChange = { text = $0 }
        context.coordinator.onSubmit = onSubmit
        context.coordinator.show(text, in: field)
        field.placeholderString = prompt
    }
}

@MainActor
final class MacSearchFieldCoordinator: NSObject, NSSearchFieldDelegate {

    // MARK: - Properties
    var onChange: (String) -> Void = { _ in }
    var onSubmit: (@MainActor () -> Void)?
    /// What was typed and has not come back from the binding, the oldest first.
    private var typed: [String] = []
    private var shown = ""

    // MARK: - Methods
    /// Puts `text` into the field, unless it is an earlier state of what the person types: a store may answer later
    /// than the next letter.
    func show(_ text: String, in field: NSTextField) {
        guard text != shown else { return }
        shown = text
        if text == field.stringValue {
            typed = []
        } else if let echo = typed.firstIndex(of: text) {
            typed.removeFirst(echo + 1)
        } else {
            typed = []
            field.stringValue = text
            field.currentEditor()?.selectedRange = NSRange(location: (text as NSString).length, length: 0)
        }
    }

    func controlTextDidChange(_ notification: Notification) {
        guard let field = notification.object as? NSTextField else { return }
        typed.append(field.stringValue)
        onChange(field.stringValue)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(NSResponder.insertNewline(_:)):
            onSubmit?()
            return false
        case #selector(NSResponder.cancelOperation(_:)):
            // The field would empty itself first. Escape belongs to the place around it, as with a `TextField`.
            control.nextResponder?.doCommand(by: selector)
            return true
        default: return false
        }
    }
}
