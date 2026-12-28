import CoreKit
import DesignSystem
import MacKit
import QuickLook
import SwiftUI

typealias ProjectMailThreadStore = ScreenStore<
    ProjectMailThreadState, ProjectMailThreadAction, ProjectMailThreadEffect
>

/// One conversation of a shared project's mail: its projects and who added it, the messages, the tasks made from it and
/// the buttons to answer it from the person's own account.
struct ProjectMailConversation: View {

    // MARK: - Dependencies
    let projectId: String
    let spaceId: String
    let onClose: () -> Void
    @StateObject private var store: ProjectMailThreadStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.mailComposer)
    private var composer
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    /// A project was chosen to take the conversation out of, so the closing dialog drops no question.
    @State private var choseProject = false
    /// The temporary file Quick Look shows, removed when it closes and with the page.
    @State private var previewURL: URL?

    // MARK: - Init
    init(
        projectId: String, spaceId: String, threadId: String, models: any SpaceScreenModelFactory,
        onClose: @escaping () -> Void
    ) {
        self.projectId = projectId
        self.spaceId = spaceId
        self.onClose = onClose
        _store = StateObject(wrappedValue: ScreenStore(models.makeProjectMailThread(threadId: threadId)))
    }

    // MARK: - Body
    var body: some View {
        content
            .background(MacColors.page)
            .observing(store) { route($0) }
            .onChange(of: isActive) { _, active in if active { store.send(.refresh) } }
            .macCommands(ProjectMailCommand.menuCommands(store.state) { perform($0) })
            .macSempSubject(store.state.phase == .content ? store.state.sempTarget : nil)
            .onMacKeyDown { press in
                guard let command = ProjectMailCommand.command(press, state: store.state) else { return false }
                perform(command)
                return true
            }
            .quickLookPreview($previewURL)
            .onChange(of: previewURL) { old, new in
                if let old, old != new { TemporaryFile.remove(old) }
            }
            .onDisappear { if let previewURL { TemporaryFile.remove(previewURL) } }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.projectThread)
            .alert(
                Text(verbatim: mailText("projectMail.takeOut.title %@", store.state.question?.projectName ?? "")),
                isPresented: Binding(get: { store.state.question != nil }, set: { _ in }),
                presenting: store.state.question,
                actions: { _ in
                    Button(role: .destructive) { send(.confirmTakeOut) } label: {
                        Text("projectMail.takeOut", bundle: .module)
                    }
                    .accessibilityIdentifier(MacMailIdentifiers.takeOutConfirm)
                    Button(role: .cancel) { send(.dismissTakeOut) } label: {
                        Text("mail.compose.cancel", bundle: .module)
                    }
                },
                message: { Text(verbatim: Self.takeOutMessage(others: $0.others)) }
            )
    }

    static func takeOutMessage(others: Bool) -> String {
        let message = mailText("projectMail.takeOut.message")
        return others ? message + " " + mailText("projectMail.takeOut.message.others") : message
    }
}

// MARK: - Subviews
private extension ProjectMailConversation {

    var state: ProjectMailThreadState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { send(.retry) })
        case .content: conversation
        }
    }

    var conversation: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                if state.actionFailed {
                    MailNotice(
                        symbol: "exclamationmark.triangle.fill",
                        text: mailText("mail.failure.title"),
                        detail: MailRefusal.actionMessage(for: nil),
                        dismiss: { send(.dismissFailure) }
                    )
                    .padding(.top, MacMetrics.Spacing.medium)
                    .accessibilityIdentifier(MacMailIdentifiers.notice)
                }
                VStack(spacing: 0) {
                    ForEach(state.messages) { message in
                        Divider()
                        MailMessageView(
                            message: message,
                            preview: { send(.preview(emailId: message.id, attachmentId: $0)) },
                            send: { forward($0) }
                        )
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier(MacMailIdentifiers.messagePrefix + message.id)
                    }
                    Divider()
                }
                .padding(.top, 14)
                if state.canReply { replyButtons.padding(.top, 14) }
                MailTasksSection(state: tasks, canAdd: state.canEdit) { forward($0) }.padding(.top, 24)
            }
            .frame(maxWidth: 820, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 40)
            .frame(maxWidth: .infinity)
        }
        .macEdgeOnceScrolled()
    }

    var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                Text(verbatim: state.subject)
                    .font(MacTypography.sectionTitle)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                menu
            }
            MailFlow(spacing: 6) {
                ForEach(state.projects) { project in
                    Button { navigator.follow(.project(id: project.id, spaceId: spaceId)) } label: {
                        Text(verbatim: project.name)
                    }
                    .macButton(.chip())
                    .accessibilityIdentifier(MacMailIdentifiers.projectChipPrefix + project.id)
                }
            }
            if !state.addedBy.isEmpty {
                Text(verbatim: mailText(
                    "projectMail.addedBy %@", ListFormatter.localizedString(byJoining: state.addedBy)
                ))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder var menu: some View {
        let commands = [ProjectMailCommand.openOwn, .takeOut].filter { $0.isOffered(state) }
        if !commands.isEmpty {
            Menu {
                ForEach(commands, id: \.self) { command in
                    Button(role: command == .takeOut ? .destructive : nil) { perform(command) } label: {
                        Label { Text(verbatim: command.title) } icon: { Image(systemName: command.symbol) }
                    }
                    .accessibilityIdentifier(command.identifier)
                }
            } label: { Image(systemName: "ellipsis") }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                .macButton(.icon)
                .macHelp(Text("projectMail.more", bundle: .module))
                .confirmationDialog(
                    Text("projectMail.takeOut", bundle: .module),
                    isPresented: Binding(
                        get: { !state.takeOutFrom.isEmpty },
                        // The dialog reports its closing before the state that answers the choice has arrived.
                        set: { if !$0, !choseProject { send(.dismissTakeOut) } }
                    )
                ) {
                    ForEach(state.takeOutFrom) { project in
                        Button(project.name) {
                            choseProject = true
                            send(.takeOut(projectId: project.id))
                        }
                    }
                }
        }
    }

    var replyButtons: some View {
        MailFlow(spacing: 8, lineSpacing: 8) {
            ForEach([ProjectMailCommand.reply, .replyAll, .forward], id: \.self) { command in
                Button { perform(command) } label: {
                    Label { Text(verbatim: command.title) } icon: { Image(systemName: command.symbol) }
                }
                .macButton(.second())
                .accessibilityIdentifier(command.identifier)
            }
        }
    }

    /// The tasks of the conversation as the person's mail draws them; a project's mail has no other projects to make
    /// them in.
    var tasks: MailThreadState {
        MailThreadState(phase: .content, tasks: state.tasks, creatingTask: state.creatingTask)
    }
}

// MARK: - Actions
private extension ProjectMailConversation {

    /// Keeps the store while the conversation writes, so that closing the page does not give a write up.
    func send(_ action: ProjectMailThreadAction) {
        store.send(action) { $0.creatingTask || $0.takingOut }
    }

    /// The actions of the views shared with the person's mail that mean something here.
    func forward(_ action: MailThreadAction) {
        switch action {
        case .toggleMessage(let emailId): send(.toggleMessage(emailId: emailId))
        case .loadBody(let emailId, let remoteImages):
            send(remoteImages ? .showImages(emailId: emailId) : .refresh)
        case .addTask: send(.addTask)
        case .open(.task(let taskId)): send(.openTask(taskId: taskId))
        case .open(.file(let fileItemId)): send(.open(fileItemId: fileItemId))
        case .retry, .refresh, .reload, .markUnread, .saveAttachment, .copyAttachment, .space, .toggleFlag, .move,
             .showDraft, .sendDraft, .editDraft, .open, .dismissFailure:
            break
        }
    }

    func perform(_ command: ProjectMailCommand) {
        switch command {
        case .reply: send(.reply(mode: .reply))
        case .replyAll: send(.reply(mode: .replyAll))
        case .forward: send(.reply(mode: .forward))
        case .openOwn: send(.openOwn)
        case .takeOut:
            choseProject = false
            send(.takeOut(projectId: nil))
        }
    }

    func route(_ effect: ProjectMailThreadEffect) {
        switch effect {
        case .close:
            previewURL = nil
            onClose()
        case .preview(let filename, _, let data): previewURL = TemporaryFile.write(data, named: filename)
        case .openFile(let fileItemId, let spaceId):
            navigator.follow(.collectionItem(id: fileItemId, databaseKey: "files", spaceId: spaceId))
        case .openTask(let taskId, let spaceId):
            navigator.follow(.item(kind: .task, id: taskId, spaceId: spaceId))
        case .compose(let start): composer(start)
        case .openOwnThread(let threadId): navigator.follow(.mailThread(id: threadId))
        }
    }
}

// MARK: - Texts
extension ProjectMailMissing {

    var text: String {
        switch self {
        case .pending: mailText("projectMail.missing.pending")
        case .mailboxUnavailable, .reauthorizationRequired: mailText("projectMail.missing.mailbox")
        case .messageNotFound: mailText("projectMail.missing.notFound")
        case .providerUnreachable: mailText("projectMail.missing.unreachable")
        case .attachmentTooLarge: mailText("projectMail.missing.tooLarge")
        }
    }
}
