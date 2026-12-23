import CoreKit
import SwiftUI

/// A short text, which wraps when it is long. What is typed waits in the drafts until Return, or until the field loses
/// the keyboard.
struct InboxTextRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var drafts: InboxDrafts
    let focus: FocusState<String?>.Binding

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            TextField(text: text, axis: .vertical) { Text(verbatim: field.placeholder ?? "") }
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .lineLimit(1...6)
                .focused(focus, equals: field.key)
                .onSubmit {
                    drafts.commit(field, of: cardId)
                    focus.wrappedValue = nil
                }
                .accessibilityLabel(Text(verbatim: field.title))
                .padding(.vertical, 5)
                .inboxValue(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }

    private var text: Binding<String> {
        Binding(get: { drafts.text(of: field, in: cardId) }, set: { drafts.write($0, in: field, of: cardId) })
    }
}
