import CoreKit
import DesignSystem
import SwiftUI

/// A long text property written in place, such as the notes of a film: it is saved when the person leaves the field.
struct NotesField: View {

    // MARK: - Dependencies
    let field: FieldView
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var draft = ""
    /// The text the typing began over. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @FocusState private var focused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft, axis: .vertical) { Text("item.media.notes.placeholder", bundle: .module) }
            .lineLimit(3...12)
            .focused($focused)
            .holdsScreen(focused)
            .disabled(!field.editable)
            .accessibilityIdentifier(CollectionsIdentifiers.fieldPrefix + field.propertyKey)
            .onAppear { draft = saved }
            .onChange(of: field.content) { _, _ in if !focused { draft = saved } }
            .onChange(of: focused) { _, isFocused in if isFocused { original = draft } else { save() } }
    }
}

// MARK: - Private
private extension NotesField {

    var saved: String {
        if case .text(let text) = field.content { return text }
        return ""
    }

    func save() {
        if draft == original {
            draft = saved
        } else if draft != saved {
            let shown = original == saved ? nil : original
            send(.edit(.setText(propertyKey: field.propertyKey, text: draft, shown: shown)))
        }
    }
}
