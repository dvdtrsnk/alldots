import CoreKit
import SwiftUI

/// A secret, such as the key of an MCP server. It is shown as dots, kept by the shared ViewModel only until the card is
/// approved, and never written to the proposal.
struct InboxSecretRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    let drafts: InboxDrafts
    let focus: FocusState<String?>.Binding
    @State private var secret = ""

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            HStack(spacing: 6) {
                SecureField(text: $secret) { Text(verbatim: field.placeholder ?? "") }
                    .textFieldStyle(.plain)
                    .font(.system(size: 13.5))
                    .focused(focus, equals: field.key)
                    .onChange(of: secret) { _, secret in drafts.write(secret, in: field, of: cardId) }
                    .onSubmit {
                        drafts.commit(field, of: cardId)
                        focus.wrappedValue = nil
                    }
                    .accessibilityLabel(Text(verbatim: field.title))
                if field.flag {
                    Image(systemName: "lock.fill").foregroundStyle(.secondary).accessibilityHidden(true)
                }
            }
            .inboxValue(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }
}
