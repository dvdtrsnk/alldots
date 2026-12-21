import CoreKit
import MacKit
import SwiftUI

// MARK: - Note
extension ItemDetailsPage {

    var noteSection: some View {
        DescriptionField(text: state.description) { send(.setDescription($0)) }
            .padding(.top, 20)
    }
}

/// The description of an item as its Markdown text, sent when the field is left.
private struct DescriptionField: View {

    let text: String
    let send: (String) -> Void
    @State private var typed: String?
    @State private var isFocused = false
    @Environment(\.macTextScale)
    private var scale

    var body: some View {
        WritingField(
            text: Binding(get: { typed ?? text }, set: { typed = $0 }),
            placeholder: String(localized: "tasks.editor.notes", bundle: .module),
            style: .init(size: MacTypography.readingSize * scale),
            isFocused: $isFocused,
            keys: .init(onEscape: { isFocused = false }),
            identifier: MacTasksIdentifiers.detailsNote
        )
        .frame(minHeight: 60, alignment: .top)
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .onChange(of: isFocused) { _, focused in if !focused { save() } }
        .onDisappear { save() }
    }

    private func save() {
        guard let new = typed else { return }
        typed = nil
        if new != text { send(new) }
    }
}
