import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The text of the card, over the draft it came from.
struct MailSempReply {

    // MARK: - Properties
    var text = ""
    private var draft: MailSempDraft?

    // MARK: - Methods
    /// Shows `new`. The draft may change in the editor, or Semp may prepare another one; what the person typed here is
    /// theirs and stays until the draft is sent or gone.
    mutating func show(_ new: MailSempDraft?) {
        if let new, draft == nil || text == draft?.body { text = new.body }
        draft = new
    }
}

/// The reply Semp prepared: its text, which the person may change, and the buttons to open it in the editor or send it.
/// After the send the card says from which account the message went. The text typed here stays in this view and goes to
/// the shared ViewModel when it is sent or when the editor is opened.
struct MailSempDraftCard: View {

    // MARK: - Dependencies
    let state: MailThreadState
    let send: (MailThreadAction) -> Void

    // MARK: - State
    @State private var reply = MailSempReply()

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "bubble.left").font(.system(size: 11, weight: .semibold))
                Text("mail.draft.title", bundle: .module).font(MacTypography.bodyStrong)
                if state.draft != nil { MailTag(text: mailText("mail.draft.badge")) }
                Spacer(minLength: 0)
                if let recipients = state.draft?.recipients, !recipients.isEmpty {
                    Text(verbatim: mailText("mail.message.to", recipients.joined(separator: ", ")))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            if state.draft != nil {
                editor
            } else if let account = state.sentFrom {
                Label { Text(verbatim: mailText("mail.draft.sentFrom", account)) } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
                .font(MacTypography.body)
            }
        }
        .padding(14)
        .background(Theme.Colors.appAccent.opacity(0.07), in: .rect(cornerRadius: MacMetrics.Radius.large))
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.large).strokeBorder(Theme.Colors.appAccent.opacity(0.2))
        }
        .onChange(of: state.draft, initial: true) { _, draft in reply.show(draft) }
    }

    // MARK: - Subviews
    @ViewBuilder private var editor: some View {
        // The editor has no height of its own; the same text under it gives it one.
        Text(verbatim: reply.text + "\n")
            .font(.system(size: 14))
            .padding(.horizontal, 5)
            .frame(maxWidth: .infinity, minHeight: 70, alignment: .topLeading)
            .hidden()
            .accessibilityHidden(true)
            .overlay { TextEditor(text: $reply.text).scrollContentBackground(.hidden).scrollDisabled(true) }
            .font(.system(size: 14))
            .accessibilityLabel(Text("mail.draft.text", bundle: .module))
            .accessibilityIdentifier(MacMailIdentifiers.draftEditor)
        if state.sendPhase == .failed {
            Text(verbatim: state.sendFailure.sendMessage(refusal: state.sendRefusal))
                .font(MacTypography.caption)
                .foregroundStyle(Theme.Colors.destructive)
        }
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Button { send(.editDraft(body: reply.text)) } label: { Text("mail.draft.edit", bundle: .module) }
                .buttonStyle(.mailOutline)
                .accessibilityIdentifier(MacMailIdentifiers.draftEdit)
            Button { send(.sendDraft(body: reply.text)) } label: {
                Text(state.sendPhase == .sending ? "mail.draft.sending" : "mail.draft.send", bundle: .module)
            }
            .buttonStyle(.macPrimary)
            .disabled(reply.text.isEmpty)
            .accessibilityIdentifier(MacMailIdentifiers.draftSend)
        }
        .disabled(state.sendPhase == .sending)
    }
}
