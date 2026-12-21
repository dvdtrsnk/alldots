import CoreKit
import MacKit
import MacNotes
import SwiftUI

/// The note of a period, edited where it stands. A note of another period is another editor.
struct JournalNote: View {

    // MARK: - Dependencies
    let page: JournalPage
    @Environment(\.screenModels)
    private var models

    // MARK: - Body
    var body: some View {
        if let models {
            JournalInterimNote(model: models.makeNoteEditor(source: .journal(kind: page.ref.kind, period: page.ref.period)))
                .id(page.ref)
        }
    }
}

struct JournalInterimNote: View {
    @StateObject private var store: ScreenStore<NoteEditorState, NoteEditorAction, NoteEditorEffect>
    init(model: @autoclosure @escaping () -> any NoteEditorScreenModel) {
        _store = StateObject(wrappedValue: ScreenStore(model()))
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(store.state.blocks) { block in
                Text(verbatim: block.text).font(.system(size: 15)).padding(.leading, CGFloat(block.indent) * 22)
            }
        }
        .observing(store)
    }
}
