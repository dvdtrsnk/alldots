import CoreKit
import DesignSystem
import SwiftUI

/// One thread: who it is with and which company and project it belongs to, the messages (the last one open, a body the
/// server holds only at the mail provider fetched when its message opens), the tasks made from it, the reply Semp
/// prepared and the buttons to answer it. Flagging, archiving and deleting sit in the toolbar. A person who may edit a
/// shared project can add the thread to it, and make tasks and copy attachments there.
struct MailThreadScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: MailThreadViewModel
    /// True until the sheet of the choice of a project has left the screen, not only until the state closed it.
    @State private var isPickerOnScreen = false

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> MailThreadViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("mail.thread.title", bundle: .module))
            .inlineNavigationTitle()
            .trailingBarItems(barItems)
            .alert(
                Text("mail.failure.title", bundle: .module),
                isPresented: actionFailed,
                actions: { dismissButton },
                message: { Text(verbatim: failureMessage) }
            )
            .sheet(
                isPresented: sheet(viewModel.state.space.picker != nil, close: .closePicker),
                onDismiss: { isPickerOnScreen = false }
            ) {
                MailSpacePickerSheet(state: viewModel.state.space) { viewModel.send(.space($0)) }
            }
            .sheet(isPresented: sheet(viewModel.state.space.taskForm != nil, close: .closeTaskForm)) {
                MailSpaceTaskSheet(state: viewModel.state.space) { viewModel.send(.space($0)) }
            }
            .onChange(of: viewModel.state.space.picker != nil) { _, isOpen in
                if isOpen { isPickerOnScreen = true }
            }
            .onChange(of: viewModel.closeRequests) { dismiss() }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MailIdentifiers.threadScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension MailThreadScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: { viewModel.send(.retry) }))
        case .content:
            thread
        }
    }

    var thread: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                MailThreadHeader(state: viewModel.state) { viewModel.send($0) }
                VStack(spacing: 0) {
                    ForEach(viewModel.state.messages) { message in
                        card(message)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier(MailIdentifiers.messagePrefix + message.emailId)
                        if message.id != viewModel.state.messages.last?.id { Divider().padding(.leading, 62) }
                    }
                }
                .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
                MailTasksSection(
                    tasks: viewModel.state.tasks,
                    creating: viewModel.state.creatingTask,
                    open: { viewModel.send(.open(.task(taskId: $0))) },
                    add: { viewModel.send(.addTask) }
                )
                MailSpaceTaskSection(state: viewModel.state.space) { viewModel.send($0) }
                if viewModel.state.draft != nil || viewModel.state.sentFrom != nil {
                    MailSempDraftCard(state: viewModel.state) { viewModel.send($0) }
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.bottom, Theme.Spacing.large)
        }
        .background(Theme.Colors.groupedBackground)
        .alert(
            Text(verbatim: viewModel.state.space.question?.title ?? ""),
            isPresented: shareAsked,
            presenting: viewModel.state.space.question,
            actions: { _ in shareButtons },
            message: { Text(verbatim: $0.message) }
        )
        .refreshesInBackground { await viewModel.refresh() }
        .safeAreaInset(edge: .bottom) { if viewModel.state.canReply { replyBar } }
    }

    func card(_ message: MailMessageItem) -> some View {
        MailMessageCard(
            message: message,
            toggle: { viewModel.send(.toggleMessage(emailId: message.emailId)) },
            loadBody: { viewModel.send(.loadBody(emailId: message.emailId)) },
            attachment: { file in attachment(file, of: message) }
        )
    }

    func attachment(_ file: MailAttachmentItem, of message: MailMessageItem) -> some View {
        MailAttachmentRow(
            file: file,
            copyTargets: copyTargets,
            save: { viewModel.send(.saveAttachment(emailId: message.emailId, attachmentId: file.attachmentId)) },
            copy: { project in
                viewModel.send(.copyAttachment(
                    emailId: message.emailId, attachmentId: file.attachmentId, project: project
                ))
            },
            open: { viewModel.send(.open($0)) }
        )
    }

    var replyBar: some View {
        HStack(spacing: Theme.Spacing.large) {
            replyButton("arrowshape.turn.up.left", "mail.reply", .reply, MailIdentifiers.reply)
            replyButton("arrowshape.turn.up.left.2", "mail.replyAll", .replyAll, MailIdentifiers.replyAll)
            replyButton("arrowshape.turn.up.right", "mail.forward", .forward, MailIdentifiers.forward)
        }
        .padding(.horizontal, Theme.Spacing.large)
        .padding(.vertical, Theme.Spacing.small)
        .glassEffect(.regular, in: .capsule)
        .padding(.bottom, Theme.Spacing.small)
    }

    func replyButton(_ symbol: String, _ label: LocalizedStringKey, _ mode: MailReplyMode, _ id: String) -> some View {
        Button { viewModel.send(.open(.reply(mode))) } label: {
            Image(systemName: symbol).font(.title3).frame(width: 36, height: 36)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label, bundle: .module))
        .accessibilityIdentifier(id)
    }

    var barItems: [BarItem] {
        let state = viewModel.state
        let flag = BarItem.button(
            id: MailIdentifiers.threadFlag,
            label: String(localized: state.flagged ? "mail.unflag" : "mail.flag", bundle: .module),
            systemImage: state.flagged ? "flag.fill" : "flag",
            tint: state.flagged ? .orange : nil
        ) { viewModel.send(.toggleFlag) }
        let archive = state.archivedOrTrashed
            ? moveItem(.restore, "mail.restore", "arrow.uturn.backward", MailIdentifiers.threadRestore)
            : moveItem(.archive, "mail.archive", "archivebox", MailIdentifiers.threadArchive)
        return [flag, archive, moveItem(.trash, "mail.trash", "trash", MailIdentifiers.threadTrash)]
    }

    func moveItem(
        _ move: MailThreadMove,
        _ label: String.LocalizationValue,
        _ symbol: String,
        _ id: String
    ) -> BarItem {
        .button(
            id: id,
            label: String(localized: label, bundle: .module),
            systemImage: symbol,
            isEnabled: !viewModel.state.acting
        ) { viewModel.send(.move(move)) }
    }

    @ViewBuilder var shareButtons: some View {
        Button { viewModel.send(.space(MailShareChoice.add.action)) } label: { Text("mail.space.confirm.add", bundle: .module) }
        Button(role: .cancel) { viewModel.send(.space(MailShareChoice.cancel.action)) } label: {
            Text("common.cancel", bundle: .module)
        }
    }

    var dismissButton: some View {
        Button(role: .cancel) { viewModel.send(.dismissFailure) } label: { Text("state.ok", bundle: .module) }
    }

    /// The linked projects the attachments can be copied into: the ones that are still there.
    var copyTargets: [MailSpaceProjectView] { viewModel.state.space.links.filter(\.usable) }

    /// The question waits until the sheet of the choice is gone: an alert shown over a closing sheet is dropped.
    var shareAsked: Binding<Bool> {
        Binding(get: { viewModel.state.space.question != nil && !isPickerOnScreen }, set: { _ in })
    }

    /// Why what the person did failed: the reason of a write into a space, else the one of the thread's own action.
    var failureMessage: String {
        viewModel.state.space.failure?.message ?? MailRefusal.actionMessage(for: viewModel.state.actionRefusal)
    }

    /// A sheet the shared state holds open while `isOpen`; closing it by hand sends `close`.
    func sheet(_ isOpen: Bool, close: MailThreadSpaceAction) -> Binding<Bool> {
        Binding(get: { isOpen }, set: { if !$0 { viewModel.send(.space(close)) } })
    }

    var actionFailed: Binding<Bool> {
        Binding(get: { viewModel.state.actionFailed }, set: { if !$0 { viewModel.send(.dismissFailure) } })
    }
}

// MARK: - Preview
#Preview("Content") {
    NavigationStack {
        MailThreadScreen(
            viewModel: MailThreadViewModel(
                model: ScriptedMailThreadScreenModel(state: PreviewMail.thread),
                router: PreviewMailRouter()
            )
        )
    }
}

#Preview("Linked to a space") {
    NavigationStack {
        MailThreadScreen(
            viewModel: MailThreadViewModel(
                model: ScriptedMailThreadScreenModel(state: PreviewMail.linkedThread),
                router: PreviewMailRouter()
            )
        )
    }
}

#Preview("Bodies at the mail provider") {
    NavigationStack {
        MailThreadScreen(
            viewModel: MailThreadViewModel(
                model: ScriptedMailThreadScreenModel(state: PreviewMail.remoteThread),
                router: PreviewMailRouter()
            )
        )
    }
}
