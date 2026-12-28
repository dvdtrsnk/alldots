import CoreKit
import DesignSystem
import QuickLook
import SwiftUI

/// One conversation of a shared project's mail: its projects and who added it, the messages, the tasks made from it
/// and the answer from the person's own account. Nothing is marked read, moved or flagged here.
struct ProjectMailThreadScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ProjectMailThreadViewModel
    private let spaceId: String

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> ProjectMailThreadViewModel, spaceId: String) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.spaceId = spaceId
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("mail.thread.title", bundle: .module))
            .inlineNavigationTitle()
            .trailingBarItems(Self.barItems(viewModel.state, send: viewModel.send))
            .alert(
                Text("mail.failure.title", bundle: .module),
                isPresented: failureShown,
                actions: { Button(role: .cancel) {} label: { Text("state.ok", bundle: .module) } },
                message: { Text(FailureKind.message(for: nil)) }
            )
            .alert(
                Text(verbatim: viewModel.state.question.map { ProjectMailText.takeOutTitle($0) } ?? ""),
                isPresented: Binding(get: { viewModel.state.question != nil }, set: { _ in }),
                presenting: viewModel.state.question,
                actions: { _ in takeOutButtons },
                message: { Text(verbatim: ProjectMailText.takeOutMessage($0)) }
            )
            .confirmationDialog(
                Text("projectMail.takeOut", bundle: .module),
                // A tap outside the choice closes it without a button.
                isPresented: Binding(
                    get: { !viewModel.state.takeOutFrom.isEmpty },
                    set: { if !$0 { viewModel.dismissProjectChoice() } }
                ),
                titleVisibility: .visible
            ) {
                projectChoices
            }
            .quickLookPreview(Binding(
                get: { viewModel.previewURL },
                set: { if $0 == nil { viewModel.closePreview() } }
            ))
            .onChange(of: viewModel.closeRequests) { dismiss() }
            // A screen replaced or closed by the app takes its temporary file with it.
            .onDisappear { viewModel.closePreview() }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MailIdentifiers.projectThreadScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Bar
extension ProjectMailThreadScreen {

    /// The "…" menu: the person's own copy of the conversation and taking it out of the project.
    static func menuEntries(_ state: ProjectMailThreadState) -> [ProjectMailMenuItem] {
        guard state.phase == .content else { return [] }
        var items: [ProjectMailMenuItem] = []
        if state.hasOwn { items.append(.openOwn) }
        if state.canRemove { items.append(.takeOut) }
        return items
    }

    static func barItems(
        _ state: ProjectMailThreadState,
        send: @escaping @MainActor (ProjectMailThreadAction) -> Void
    ) -> [BarItem] {
        let entries = menuEntries(state).map { item in
            BarMenuEntry.action(
                item.title(),
                id: item.identifier,
                isDestructive: item == .takeOut
            ) { send(item.action) }
        }
        guard !entries.isEmpty else { return [] }
        return [.menu(
            id: MailIdentifiers.projectThreadMenu,
            label: String(localized: "mail.thread.title", bundle: .module),
            systemImage: "ellipsis",
            entries: entries
        )]
    }
}

/// An entry of the "…" menu of a project's conversation.
enum ProjectMailMenuItem: Equatable {

    case openOwn
    case takeOut

    var identifier: String {
        switch self {
        case .openOwn: MailIdentifiers.projectThreadOpenOwn
        case .takeOut: MailIdentifiers.projectThreadTakeOut
        }
    }

    var action: ProjectMailThreadAction {
        switch self {
        case .openOwn: .openOwn
        case .takeOut: .takeOut(projectId: nil)
        }
    }

    func title(bundle: Bundle = .module) -> String {
        switch self {
        case .openOwn: String(localized: "projectMail.openOwn", bundle: bundle)
        case .takeOut: String(localized: "projectMail.takeOut", bundle: bundle)
        }
    }
}

// MARK: - Subviews
private extension ProjectMailThreadScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(.failure(
                message: Text(FailureKind.message(for: viewModel.state.failure)),
                retry: { viewModel.send(.retry) }
            ))
        case .content:
            thread
        }
    }

    var thread: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
                header
                VStack(spacing: 0) {
                    ForEach(viewModel.state.messages) { message in
                        card(message)
                        if message.id != viewModel.state.messages.last?.id { Divider().padding(.leading, 62) }
                    }
                }
                .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
                if !viewModel.state.tasks.isEmpty || viewModel.state.canEdit {
                    MailTasksSection(
                        tasks: viewModel.state.tasks,
                        creating: viewModel.state.creatingTask,
                        open: { viewModel.send(.openTask(taskId: $0)) },
                        add: { viewModel.send(.addTask) },
                        canAdd: viewModel.state.canEdit,
                        showsFooter: false
                    )
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.bottom, Theme.Spacing.large)
        }
        .background(Theme.Colors.groupedBackground)
        .refreshesInBackground { await viewModel.refresh() }
        .safeAreaInset(edge: .bottom) { if viewModel.state.canReply { replyBar } }
    }

    @ViewBuilder var header: some View {
        let view = ProjectMailThreadHeader(state: viewModel.state) { viewModel.openProject($0, spaceId: spaceId) }
        if let target = viewModel.state.sempTarget {
            view.contentShape(Rectangle()).dropTarget(target)
        } else {
            view
        }
    }

    func card(_ message: MailMessageItem) -> some View {
        MailMessageCard(
            message: message,
            toggle: { viewModel.send(.toggleMessage(emailId: message.emailId)) },
            loadBody: { viewModel.send(.refresh) },
            attachment: { file in attachment(file, of: message) }
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MailIdentifiers.messagePrefix + message.emailId)
    }

    func attachment(_ file: MailAttachmentItem, of message: MailMessageItem) -> some View {
        var save: (() -> Void)?
        if viewModel.state.canEdit {
            save = { viewModel.send(.saveAttachment(emailId: message.emailId, attachmentId: file.attachmentId)) }
        }
        return MailAttachmentRow(
            file: file,
            copyTargets: [],
            save: save,
            copy: { _ in },
            open: { if case .file(let fileItemId) = $0 { viewModel.send(.open(fileItemId: fileItemId)) } },
            showsProject: false,
            preview: { viewModel.send(.preview(emailId: message.emailId, attachmentId: file.attachmentId)) }
        )
    }

    var replyBar: some View {
        Menu {
            Button { viewModel.send(.reply(mode: .replyAll)) } label: { Text("mail.replyAll", bundle: .module) }
                .accessibilityIdentifier(MailIdentifiers.replyAll)
            Button { viewModel.send(.reply(mode: .forward)) } label: { Text("mail.forward", bundle: .module) }
                .accessibilityIdentifier(MailIdentifiers.forward)
        } label: {
            Label { Text("mail.reply", bundle: .module) } icon: { Image(systemName: "arrowshape.turn.up.left") }
                .padding(.horizontal, Theme.Spacing.large)
                .padding(.vertical, Theme.Spacing.small)
        } primaryAction: {
            viewModel.send(.reply(mode: .reply))
        }
        .buttonStyle(.plain)
        .glassEffect(.regular, in: .capsule)
        .padding(.bottom, Theme.Spacing.small)
        .accessibilityIdentifier(MailIdentifiers.reply)
    }

    @ViewBuilder var takeOutButtons: some View {
        Button(role: .destructive) { viewModel.send(.confirmTakeOut) } label: {
            Text("projectMail.takeOut", bundle: .module)
        }
        Button(role: .cancel) { viewModel.send(.dismissTakeOut) } label: { Text("common.cancel", bundle: .module) }
    }

    @ViewBuilder var projectChoices: some View {
        ForEach(viewModel.state.takeOutFrom) { project in
            Button { viewModel.send(.takeOut(projectId: project.id)) } label: { Text(verbatim: project.name) }
        }
        Button(role: .cancel) { viewModel.send(.dismissTakeOut) } label: { Text("common.cancel", bundle: .module) }
    }

    var failureShown: Binding<Bool> {
        Binding(
            get: { viewModel.state.actionFailed || viewModel.isPreviewFailed },
            set: {
                guard !$0 else { return }
                if viewModel.state.actionFailed { viewModel.send(.dismissFailure) }
                viewModel.isPreviewFailed = false
            }
        )
    }
}

// MARK: - Preview
#Preview("Content") {
    NavigationStack {
        ProjectMailThreadScreen(
            viewModel: ProjectMailThreadViewModel(
                model: ScriptedProjectMailThreadScreenModel(state: PreviewMail.projectThread),
                router: PreviewMailRouter()
            ),
            spaceId: "s1"
        )
    }
}
