import MacKit
import MacNotes
import SwiftUI

// MARK: - Note
extension ItemDetailsPage {

    /// The description, kept as Markdown: the editor hands every change to the shared model and shows a description
    /// that was changed elsewhere.
    var noteSection: some View {
        MacNoteView(
            source: .text(state.description),
            models: models.content(in: spaceId),
            placeholder: String(localized: "tasks.editor.notes", bundle: .module),
            minHeight: 90,
            showsHandles: showsNoteHandles,
            text: state.description,
            // The editor reads the person's role itself; it does not know of a calendar that keeps the description.
            readOnly: state.bindingReadOnly,
            onTextChanged: { [session] in session.write(note: $0, shown: $1) }
        )
        .padding(.top, 20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.detailsNote)
    }

    /// The page of a task, which an event shows as its second side. An occurrence that is not stored has none yet. The
    /// editor reads the person's role itself: made anew for another role, it would drop the notice of a refused write.
    @ViewBuilder var taskPageSection: some View {
        if !isEvent, let storedId = state.storedId {
            VStack(alignment: .leading, spacing: 0) {
                DetailSectionHeader(title: Text("details.taskPage", bundle: .module), trailing: { EmptyView() })
                MacNoteView(
                    source: .page(itemId: storedId, titleEditable: false),
                    models: models.content(in: spaceId),
                    title: state.title,
                    placeholder: String(localized: "details.taskPage.placeholder", bundle: .module),
                    minHeight: 90,
                    showsHandles: showsNoteHandles
                )
            }
            .padding(.top, 20)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacTasksIdentifiers.detailsTaskPage)
        }
    }

    /// The handles of the blocks need the margin that only the page in a tab has.
    private var showsNoteHandles: Bool { margin >= MacNoteView.margin }
}
