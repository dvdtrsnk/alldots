import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The messages the person or Semp began and did not send. A click goes on writing one.
struct MailDraftList: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailDraftsStore

    // MARK: - Body
    var body: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content where store.state.drafts.isEmpty:
            MacStatusView(.empty(title: Text("mail.drafts.empty", bundle: .module), symbol: "doc"))
        case .content:
            ScrollView {
                MailDraftRows(store: store, drafts: store.state.drafts).padding(6)
            }
            .macEdgeOnceScrolled()
        }
    }
}

/// The rows of `drafts`, for a list of their own or over the threads of a Drafts folder.
struct MailDraftRows: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailDraftsStore
    let drafts: [MailDraftItem]
    @Environment(\.mailComposer)
    private var composer

    // MARK: - State
    @State private var discarding: MailDraftItem?

    // MARK: - Body
    var body: some View {
        LazyVStack(spacing: 1) {
            if store.state.actionFailed {
                MailNotice(
                    symbol: "exclamationmark.triangle.fill",
                    text: mailText("mail.failure.title"),
                    detail: mailText("mail.failure.message"),
                    dismiss: { store.send(.dismissFailure) }
                )
            }
            ForEach(drafts) { draft in
                Button { composer(.draft(draftId: draft.id)) } label: { MailDraftRow(draft: draft) }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button { composer(.draft(draftId: draft.id)) } label: {
                            Text("mail.ownDraft.edit", bundle: .module)
                        }
                        Divider()
                        Button(role: .destructive) { discarding = draft } label: {
                            Text("mail.drafts.discard", bundle: .module)
                        }
                    }
                    .accessibilityIdentifier(MacMailIdentifiers.draftRowPrefix + draft.id)
            }
        }
        .confirmationDialog(
            Text("mail.drafts.discard.title", bundle: .module), isPresented: isDiscarding, presenting: discarding
        ) { draft in
            Button(role: .destructive) { store.send(.discard(draftId: draft.id)) } label: {
                Text("mail.compose.discard", bundle: .module)
            }
        } message: { _ in Text("mail.drafts.discard.message", bundle: .module) }
    }

    private var isDiscarding: Binding<Bool> {
        Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } })
    }
}

/// One draft: who it is for, when it was last written, the subject and the beginning of the text.
private struct MailDraftRow: View {

    let draft: MailDraftItem

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: draft.bySemp ? "bubble.left" : "pencil")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 30, height: 30)
                .background(Color.primary.opacity(MacMetrics.Fill.selected), in: .circle)
                .padding(.leading, 15)
            VStack(alignment: .leading, spacing: 1) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: recipients).font(MacTypography.bodyStrong)
                    Spacer(minLength: 4)
                    Text(verbatim: MailFormatting.listTime(draft.updatedAt))
                        .font(MacTypography.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .fixedSize()
                }
                HStack {
                    Text(verbatim: draft.subject.isEmpty ? mailText("mail.drafts.noSubject") : draft.subject)
                        .font(MacTypography.body)
                    Spacer(minLength: 4)
                    if draft.hasAttachment {
                        Image(systemName: "paperclip").font(.system(size: 10.5)).foregroundStyle(.secondary)
                    }
                }
                Text(verbatim: draft.preview).font(MacTypography.caption).foregroundStyle(.secondary)
                if draft.bySemp {
                    MailTag(text: mailText("mail.drafts.bySemp"), symbol: "bubble.left").padding(.top, 3)
                }
            }
            .lineLimit(1)
        }
        .padding(.trailing, 10)
        .padding(.vertical, 7)
        .macRow(radius: MacMetrics.Radius.medium)
        .help([recipients, draft.subject, MailFormatting.fullTime(draft.updatedAt)].joined(separator: "\n"))
        .accessibilityElement(children: .combine)
    }

    private var recipients: String {
        draft.recipients.isEmpty ? mailText("mail.drafts.noRecipient") : draft.recipients.joined(separator: ", ")
    }
}
