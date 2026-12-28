import MacKit
import MacNotes
import SwiftUI

// MARK: - Note
extension ItemDetailsPage {

    /// The description, kept as Markdown: the editor hands every change to the shared model and shows a description
    /// that was changed elsewhere. The handles of its blocks need the margin that only the page in a tab has.
    var noteSection: some View {
        MacNoteView(
            source: .text(state.description),
            models: models.content(in: spaceId),
            placeholder: String(localized: "tasks.editor.notes", bundle: .module),
            minHeight: 90,
            showsHandles: margin >= MacNoteView.margin,
            text: state.description,
            // The editor reads the person's role itself; it does not know of a calendar that keeps the description.
            readOnly: state.bindingReadOnly,
            onTextChanged: { [session] in session.write(note: $0, shown: $1) }
        )
        .padding(.top, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.detailsNote)
    }

}
