import MacKit
import MacNotes
import SwiftUI

// MARK: - Note
extension ItemDetailsPage {

    /// The description, kept as Markdown: the editor hands every change to the shared model and shows a description
    /// that was changed elsewhere. The handles of its blocks need the margin that only the page in a tab has.
    var noteSection: some View {
        Group {
            // The editor of a shared project reads the person's role itself; it does not know of a calendar that
            // keeps the description.
            if state.bindingReadOnly, !state.readOnly {
                lockedNote
            } else {
                MacNoteView(
                    source: .text(state.description),
                    models: models.content(in: spaceId),
                    placeholder: String(localized: "tasks.editor.notes", bundle: .module),
                    minHeight: 90,
                    showsHandles: margin >= MacNoteView.margin,
                    text: state.description,
                    onTextChanged: { [session] in session.write(note: $0, shown: $1) }
                )
            }
        }
        .padding(.top, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.detailsNote)
    }

    private var lockedNote: some View {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let text = (try? AttributedString(markdown: state.description, options: options))
            ?? AttributedString(state.description)
        return Text(text)
            .font(MacTypography.body)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
