import AppKit
import DesignSystem
import MacKit
import SwiftUI

/// The text of a value while it is edited in place, all of it selected: Return and leaving the field save it, Escape
/// does not, Tab saves it and goes on to the next one.
struct InlineTextEditor: View {

    // MARK: - Dependencies
    /// The name of the value, for VoiceOver.
    let label: String
    let text: String
    /// Saves what was typed, the first text, over the one the editing began with.
    let save: (String, String) -> Void
    /// Ends the editing; true for Tab.
    let end: (Bool) -> Void

    // MARK: - Body
    var body: some View {
        InlineTextField(label: label, text: text, save: save, end: end)
            .padding(.horizontal, 6)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.small))
            .keyboardRing()
            // It exists only while its value is edited.
            .holdsScreen(true)
    }
}

/// An AppKit field, because a SwiftUI one in a row of a lazy stack does not take the focus as it appears, and keeps
/// Escape and Tab to itself.
private struct InlineTextField: NSViewRepresentable {

    // MARK: - Dependencies
    let label: String
    let text: String
    let save: (String, String) -> Void
    let end: (Bool) -> Void

    // MARK: - NSViewRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> FocusingTextField {
        let field = FocusingTextField(string: text)
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = .systemFont(ofSize: 13)
        field.cell?.isScrollable = true
        field.cell?.usesSingleLineMode = true
        field.delegate = context.coordinator
        context.coordinator.follow(field)
        field.setAccessibilityLabel(label)
        field.setAccessibilityIdentifier(MacCollectionsIdentifiers.cellEditor)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateNSView(_ field: FocusingTextField, context: Context) { context.coordinator.parent = self }

    /// A row that scrolls out of the table takes its field along; what was typed is saved.
    static func dismantleNSView(_ field: FocusingTextField, coordinator: Coordinator) {
        coordinator.finish(field, saving: true)
    }

    // MARK: - Coordinator
    @MainActor
    final class Coordinator: NSObject, NSTextFieldDelegate {

        var parent: InlineTextField
        /// The text the editing began with: one the person did not touch is not written over a newer value.
        private let original: String
        private var isDone = false
        private let editing = MacEditing()

        init(_ parent: InlineTextField) {
            self.parent = parent
            original = parent.text
        }

        /// What is typed is saved before the app ends, too.
        func follow(_ control: NSControl) {
            editing.save = { [weak self, weak control] in if let control { self?.finish(control, saving: true) } }
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            switch selector {
            case #selector(NSResponder.insertNewline(_:)): finish(control, saving: true)
            case #selector(NSResponder.insertTab(_:)): finish(control, saving: true, goingOn: true)
            case #selector(NSResponder.cancelOperation(_:)): finish(control, saving: false)
            default: return false
            }
            return true
        }

        func controlTextDidEndEditing(_ notification: Notification) {
            if let control = notification.object as? NSControl { finish(control, saving: true) }
        }

        func finish(_ control: NSControl, saving: Bool, goingOn: Bool = false) {
            guard !isDone else { return }
            isDone = true
            editing.save = nil
            if saving, control.stringValue != original { parent.save(control.stringValue, original) }
            parent.end(goingOn)
        }
    }
}

/// A field that takes the focus as soon as it is in a window.
private final class FocusingTextField: NSTextField {

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        // Not during the layout that put it there, where a change of the focus is dropped.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window === window else { return }
            window.makeFirstResponder(self)
        }
    }
}
