import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One conversation: who it is with and which company and project it belongs to, the messages (the last one open), the
/// drafts in it, the tasks made from it, the reply Semp prepared and the buttons to answer it.
struct MailConversationView: View {

    // MARK: - Dependencies
    @ObservedObject var store: MailThreadStore
    /// The unsent drafts of the conversation, also those the mail provider has not got yet.
    let drafts: [MailDraftItem]
    /// The conversation was put away.
    let onClose: () -> Void
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.mailComposer)
    private var composer

    // MARK: - State
    @State private var showsAll = false
    /// The project the conversation is asked to be taken out of.
    @State var takingOut: MailSpaceProjectView?
    @State private var isPickerOnScreen = false

    // MARK: - Body
    var body: some View {
        content
            .background(MacColors.page)
            .observing(store) { effect in
                switch effect {
                case .close: onClose()
                case .compose(let start): composer(start)
                case .openTask(let id): navigator.follow(.item(kind: .task, id: id))
                case .openFile(let id): navigator.follow(.collectionItem(id: id, databaseKey: "files"))
                case .openInSpace(let item): navigator.follow(Self.destination(of: item))
                }
            }
            .onChange(of: offeredDraft, initial: true) { _, id in if let id { store.send(.showDraft(draftId: id)) } }
            .onChange(of: drafts.first(where: \.bySemp)) { old, new in
                // Its editor changed it, sent it or discarded it.
                if let id = new?.id ?? old?.id, old != nil { store.send(.showDraft(draftId: id)) }
            }
            // A question nobody can answer any more would keep the store for good.
            .onDisappear { if state.space.question != nil { store.send(.space(.dismissLink)) } }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.thread)
            .alert(
                Text(verbatim: state.space.question?.title ?? ""),
                isPresented: shareAsked,
                presenting: state.space.question,
                actions: { _ in shareButtons },
                message: { Text(verbatim: $0.message) }
            )
            .background {
                Color.clear.alert(
                    Text(verbatim: takingOut.map { mailText("projectMail.takeOut.title %@", $0.title) } ?? ""),
                    isPresented: Binding(get: { takingOut != nil }, set: { if !$0 { takingOut = nil } }),
                    presenting: takingOut,
                    actions: { link in takeOutButtons(link) },
                    message: { _ in Text("projectMail.takeOut.message", bundle: .module) }
                )
            }
    }
}

// MARK: - Subviews
private extension MailConversationView {

    var state: MailThreadState { store.state }

    /// The question waits until the choice is gone.
    var shareAsked: Binding<Bool> {
        Binding(get: { state.space.question != nil && !isPickerOnScreen }, set: { _ in })
    }

    @ViewBuilder var shareButtons: some View {
        Button { store.sendKeeping(.space(.confirmLink)) } label: { Text("mail.space.confirm.add", bundle: .module) }
        Button(role: .cancel) { store.send(.space(.dismissLink)) } label: {
            Text("mail.compose.cancel", bundle: .module)
        }
    }

    @ViewBuilder func takeOutButtons(_ link: MailSpaceProjectView) -> some View {
        Button(role: .destructive) { store.sendKeeping(.space(.unlink(link.project))) } label: {
            Text("mail.space.remove", bundle: .module)
        }
        Button(role: .cancel) {} label: { Text("mail.compose.cancel", bundle: .module) }
    }

    /// Semp's draft that the conversation does not show yet.
    var offeredDraft: String? {
        guard state.phase == .content, state.draft == nil, state.sendPhase != .sent else { return nil }
        return drafts.first(where: \.bySemp)?.id
    }

    /// The person's own drafts, each once: the conversation names those the mail provider has.
    var ownDrafts: [MailThreadDraft] {
        let named = Set(state.otherDrafts.map(\.id))
        let others = drafts.filter { !$0.bySemp && !named.contains($0.id) }
        return state.otherDrafts + others.map {
            MailThreadDraft(id: $0.id, date: $0.updatedAt, toNames: $0.recipients, preview: $0.preview)
        }
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content: conversation
        }
    }

    var conversation: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                MailConversationHeader(
                    state: state,
                    send: { store.sendKeeping($0) },
                    takeOut: { takingOut = $0 },
                    isPickerOnScreen: $isPickerOnScreen
                )
                if state.actionFailed {
                    MailNotice(
                        symbol: "exclamationmark.triangle.fill",
                        text: mailText("mail.failure.title"),
                        detail: state.space.failure?.message
                            ?? MailRefusal.actionMessage(for: state.actionRefusal),
                        dismiss: { store.send(.dismissFailure) }
                    )
                    .padding(.top, MacMetrics.Spacing.medium)
                    .accessibilityIdentifier(MacMailIdentifiers.notice)
                }
                VStack(spacing: 0) {
                    let hidden = showsAll ? nil : Self.hiddenRange(state.messages)
                    ForEach(Array(state.messages.enumerated()), id: \.element.id) { index, message in
                        if index == hidden?.lowerBound { showAll(hidden?.count ?? 0) }
                        if hidden?.contains(index) != true {
                            Divider()
                            MailMessageView(message: message, projects: state.space.targets) {
                                store.sendKeeping($0)
                            }
                                .accessibilityElement(children: .contain)
                                .accessibilityIdentifier(MacMailIdentifiers.messagePrefix + message.id)
                        }
                    }
                    ForEach(ownDrafts) { draft in
                        Divider()
                        MailOwnDraftRow(draft: draft) { composer(.draft(draftId: draft.id)) }
                    }
                    Divider()
                }
                .padding(.top, 14)
                if state.canReply { replyButtons.padding(.top, 14) }
                if state.draft != nil || state.sentFrom != nil {
                    MailSempDraftCard(state: state) { store.sendKeeping($0) }.padding(.top, 20)
                }
                MailTasksSection(state: state) { store.sendKeeping($0) }.padding(.top, 24)
            }
            .frame(maxWidth: 820, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 40)
            .frame(maxWidth: .infinity)
        }
        .macEdgeOnceScrolled()
    }

    var replyButtons: some View {
        MailFlow(spacing: 8, lineSpacing: 8) {
            replyButton("mail.reply", "arrowshape.turn.up.left", .reply)
            replyButton("mail.replyAll", "arrowshape.turn.up.left.2", .replyAll)
            replyButton("mail.forward", "arrowshape.turn.up.right", .forward)
        }
    }

    func replyButton(_ title: LocalizedStringKey, _ symbol: String, _ mode: MailReplyMode) -> some View {
        Button { store.send(.open(.reply(mode))) } label: {
            Label { Text(title, bundle: .module) } icon: { Image(systemName: symbol) }
        }
        .macButton(.second())
        .accessibilityIdentifier("mail.thread.bottom.\(symbol)")
    }
}

// MARK: - Sending
extension MailThreadStore {

    /// Sends `action` and keeps the store until what it writes is written: the person may open another conversation or
    /// close the page meanwhile, and the shared ViewModel, released, would give the write up.
    func sendKeeping(_ action: MailThreadAction) {
        send(action) { state in
            state.sendPhase == .sending || state.acting || state.creatingTask
                || state.space.writingLink || state.space.creatingTask || state.space.question != nil
                || state.messages.contains {
                    $0.attachments.contains { file in
                        file.savePhase == .saving || file.spaceCopies.values.contains { $0.phase == .saving }
                    }
                }
        }
    }
}

// MARK: - Shared projects
extension MailConversationView {

    /// Where something a link, a new task or a copy made is shown.
    static func destination(of item: MailSpaceItem) -> MacDestination {
        switch item.kind {
        case .project: .project(id: item.itemId, spaceId: item.spaceId)
        case .task: .item(kind: .task, id: item.itemId, spaceId: item.spaceId)
        case .file: .collectionItem(id: item.itemId, databaseKey: "files", spaceId: item.spaceId)
        }
    }
}

// MARK: - Older messages
extension MailConversationView {

    /// The closed messages in the middle of a long conversation, which one line stands for: all between the first and
    /// the one before the first open message, when they are three or more.
    static func hiddenRange(_ messages: [MailMessageItem]) -> Range<Int>? {
        guard let open = messages.firstIndex(where: \.expanded), open - 2 >= 3 else { return nil }
        return 1..<(open - 1)
    }

    private func showAll(_ count: Int) -> some View {
        VStack(spacing: 0) {
            Divider()
            Button { withAnimation(MacMetrics.animation) { showsAll = true } } label: {
                HStack(spacing: 8) {
                    Image(systemName: "ellipsis").frame(width: 30)
                    Text(verbatim: mailText("mail.thread.older", count))
                    Spacer(minLength: 0)
                }
                .font(MacTypography.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .frame(height: 30)
                .macRow()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(MacMailIdentifiers.showAll)
        }
    }
}

/// The top of a conversation: the subject, the sender, the company and the project with the chains that say where each
/// comes from, and the accounts with the number of messages.
private struct MailConversationHeader: View {

    // MARK: - Dependencies
    let state: MailThreadState
    let send: (MailThreadAction) -> Void
    let takeOut: (MailSpaceProjectView) -> Void
    @Binding var isPickerOnScreen: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: state.subject)
                .font(MacTypography.sectionTitle)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            MailFlow(spacing: 6) {
                sender
                MailLinkChip(text: state.company.text ?? mailText("mail.thread.noCompany"), link: state.company.link)
                MailLinkChip(text: state.project.text ?? mailText("mail.thread.noProject"), link: state.project.link)
                MailProjectLinks(state: state.space, send: send, takeOut: takeOut, isPickerOnScreen: $isPickerOnScreen)
            }
            Text(verbatim: mailText(
                "mail.thread.summary", state.mailboxNames.joined(separator: ", "), state.messageCount
            ))
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
        }
    }

    private var name: String {
        [state.senderName, state.senderRelationship.map(MailFormatting.relationship)].compactMap(\.self)
            .filter { !$0.isEmpty }.joined(separator: mailSeparator)
    }

    private var sender: some View {
        HStack(spacing: 5) {
            MailAvatar(name: state.senderName, address: state.senderAddress, size: 16)
            Text(verbatim: name)
        }
        .macChip()
        .help(state.senderAddress)
    }
}

/// An unsent draft in the conversation; a click goes on writing it.
private struct MailOwnDraftRow: View {

    // MARK: - Dependencies
    let draft: MailThreadDraft
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "pencil").foregroundStyle(.orange).frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("mail.ownDraft.title", bundle: .module).font(MacTypography.bodyStrong)
                        Text(verbatim: draft.toNames.joined(separator: ", "))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        Text(verbatim: MailFormatting.messageTime(draft.date))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                    }
                    Text(verbatim: preview).font(MacTypography.body).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .padding(.vertical, 9)
            .padding(.horizontal, 6)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(mailText("mail.ownDraft.edit"))
        .accessibilityIdentifier(MacMailIdentifiers.ownDraftPrefix + draft.id)
    }

    private var preview: String {
        draft.preview.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
    }
}
