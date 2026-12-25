import CoreKit
import MacNotes
import SwiftUI

/// The content a card writes into a page, in the note editor under its label; each change goes to the card's field as
/// Markdown.
struct InboxPageRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var desk: InboxDesk
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            InboxFieldLabel(field: field).frame(minHeight: 28)
            InboxPageEditor(cardId: cardId, field: field, desk: desk, note: desk.note, models: models)
                .id(cardId)
        }
    }
}

private struct InboxPageEditor: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    let desk: InboxDesk
    let note: MacNoteFocus
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        MacNoteView(
            source: .text(field.text),
            models: models,
            minHeight: 84,
            bodySize: 14,
            showsHandles: false,
            focus: note,
            text: field.text
        ) { text, _ in desk.write(note: text, in: field, of: cardId) }
            .inboxWriting()
    }
}
