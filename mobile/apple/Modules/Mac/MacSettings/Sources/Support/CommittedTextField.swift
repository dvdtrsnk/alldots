import SwiftUI

/// A field for a stored name, written when the person is done with it: with Return, when the field loses the keyboard
/// and when it goes away. An emptied field shows the stored name again, and a name changed elsewhere replaces the text
/// the person is not editing.
struct CommittedTextField: View {

    // MARK: - Dependencies
    private let title: LocalizedStringKey
    private let stored: String
    private let commit: (String) -> Void
    @State private var text: String
    /// The last text written, so that leaving the field and then the page writes it once.
    @State private var written: String?
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(_ title: LocalizedStringKey, stored: String, commit: @escaping (String) -> Void) {
        self.title = title
        self.stored = stored
        self.commit = commit
        _text = State(initialValue: stored)
    }

    // MARK: - Body
    var body: some View {
        TextField(text: $text) { Text(title, bundle: .module) }
            .focused($isFocused)
            .onSubmit(submit)
            .onChange(of: isFocused) { _, isFocused in if !isFocused { finish() } }
            .onChange(of: stored) { _, new in
                written = nil
                if !isFocused { text = new }
            }
            .onDisappear(perform: finish)
    }

    // MARK: - Private
    /// Return writes the text again although it was written before, which may have been refused.
    private func submit() {
        written = nil
        finish()
    }

    private func finish() {
        switch Self.change(typed: text, stored: written ?? stored) {
        case .restore: text = written ?? stored
        case .write(let name):
            written = name
            commit(name)
        case nil: break
        }
    }

    // MARK: - Change
    enum Change: Equatable {

        case restore
        case write(String)
    }

    /// What leaving the field does with `typed`; nil when there is nothing to write.
    static func change(typed: String, stored: String) -> Change? {
        let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { return .restore }
        return name == stored ? nil : .write(name)
    }
}
