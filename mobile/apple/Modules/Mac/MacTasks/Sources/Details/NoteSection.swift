import CoreKit
import MacNotes
import SwiftUI

// MARK: - Note
extension ItemDetailsPage {

    /// The description, kept as Markdown: the editor hands every change to the shared model and shows a description
    /// that was changed elsewhere. The handles of its blocks need the margin that only the page in a tab has.
    var noteSection: some View {
        MacNoteView(
            source: .text(state.description),
            models: models,
            placeholder: String(localized: "tasks.editor.notes", bundle: .module),
            minHeight: 90,
            showsHandles: margin >= MacNoteView.margin,
            text: state.description,
            onTextChanged: { [session] in session.store.send(.setDescription($0)) }
        )
        .padding(.top, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.detailsNote)
    }
}
