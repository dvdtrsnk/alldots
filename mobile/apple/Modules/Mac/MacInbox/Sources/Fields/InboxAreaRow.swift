import CoreKit
import SwiftUI

/// A longer text in Markdown under its label.
struct InboxAreaRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var drafts: InboxDrafts
    let focus: FocusState<String?>.Binding

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            InboxFieldLabel(field: field).frame(minHeight: 28)
            TextEditor(text: Binding(
                get: { drafts.text(of: field, in: cardId) },
                set: { drafts.write($0, in: field, of: cardId) }
            ))
            .font(.system(size: 13.5))
            .lineSpacing(2)
            .scrollContentBackground(.hidden)
            .focused(focus, equals: field.key)
            .frame(minHeight: 84, maxHeight: 360)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(verbatim: field.title))
            .inboxWriting(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }
}
