import CoreKit
import MacNotes
import SwiftUI

/// The note of a period, edited where it stands on the page. The handles of its blocks stand in the page's margin.
struct JournalNote: View {

    // MARK: - Dependencies
    let page: JournalPage
    /// What the period is called, in the path of a subpage of its note.
    let title: String
    /// The least height, below whose text a click writes on.
    var minHeight: CGFloat = 0
    @Environment(\.screenModels)
    private var models

    // MARK: - Body
    var body: some View {
        if let models {
            MacNoteView(
                source: .journal(kind: page.ref.kind, period: page.ref.period),
                models: models,
                title: title,
                trail: [String(localized: "journal.title", bundle: .module)],
                minHeight: minHeight
            )
        }
    }
}
