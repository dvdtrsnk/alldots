import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The mail of a shared project: its conversations and the one that is open, side by side as far as the page is wide.
/// It has no folders and no filter, and nothing here files, flags or marks mail.
struct ProjectMailPage: View {

    // MARK: - Dependencies
    let projectId: String
    let spaceId: String
    private let models: any SpaceScreenModelFactory
    @StateObject private var store: ProjectMailStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    /// The conversation that is open; the one the page was opened with stands until the person picks another.
    @State private var selected: String?
    @AppStorage("mac.mail.list.width")
    private var listWidth = Double(MailColumns.listDefault)

    // MARK: - Init
    init(projectId: String, spaceId: String, thread: String?, models: any SpaceScreenModelFactory) {
        self.projectId = projectId
        self.spaceId = spaceId
        self.models = models
        _store = StateObject(wrappedValue: ScreenStore(models.makeProjectMail(projectId: projectId)))
        _selected = State(initialValue: thread)
    }

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            columns(MailColumns(
                width: proxy.size.width, showsFolders: false, folderWidth: 0, listWidth: listWidth
            ))
        }
        .macPage(title: mailText("mail.title"), breadcrumb: breadcrumb)
        .onMacKeyDown(handle)
        .observing(store) { effect in
            guard case .openThread(let threadId, _) = effect else { return }
            selected = threadId
        }
        .onChange(of: isActive) { _, active in if active { store.send(.refresh) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.projectPage)
    }
}

typealias ProjectMailStore = ScreenStore<ProjectMailState, ProjectMailAction, ProjectMailEffect>

// MARK: - Columns
private extension ProjectMailPage {

    var breadcrumb: [MacCrumb] {
        let name = CollectionTitleHints.itemTitle(id: projectId)
        return name.map { [MacCrumb($0, destination: .project(id: projectId, spaceId: spaceId))] } ?? []
    }

    @ViewBuilder
    func columns(_ columns: MailColumns) -> some View {
        HStack(spacing: 0) {
            if let list = columns.list {
                listColumn.frame(width: list)
                MailColumnDivider(width: $listWidth, range: MailColumns.listRange, standard: MailColumns.listDefault)
                conversation(goesBack: false).frame(maxWidth: .infinity)
            } else if selected != nil {
                conversation(goesBack: true)
            } else {
                listColumn
            }
        }
    }

    @ViewBuilder var listColumn: some View {
        let state = store.state
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure?.kind) { store.send(.retry) })
        case .empty:
            MacStatusView(.empty(
                title: Text("projectMail.empty", bundle: .module),
                message: Text("projectMail.empty.message", bundle: .module),
                symbol: "envelope"
            ))
        case .content: list
        }
    }

    var list: some View {
        ScrollViewReader { proxy in
            threads.onChange(of: selected) { _, threadId in
                if let threadId { proxy.scrollTo(threadId) }
            }
        }
    }

    var threads: some View {
        ScrollView {
            LazyVStack(spacing: 1) {
                if store.state.failure != nil {
                    MailNotice(
                        symbol: "exclamationmark.triangle.fill",
                        text: mailText("mail.failure.title"),
                        detail: MailRefusal.actionMessage(for: nil),
                        action: Text("mail.message.retry", bundle: .module),
                        perform: { store.send(.refresh) }
                    )
                }
                ForEach(store.state.threads) { thread in
                    row(thread).id(thread.threadId).onAppear { loadMore(after: thread) }
                }
                if store.state.loadingMore { ProgressView().controlSize(.small) }
            }
            .padding(MacMetrics.Spacing.small)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.list)
    }

    func loadMore(after thread: ProjectMailThreadItem) {
        let state = store.state
        guard state.hasMore, !state.loadingMore, thread.id == state.threads.last?.id else { return }
        store.send(.loadMore)
    }

    func row(_ thread: ProjectMailThreadItem) -> some View {
        Button { open(thread.threadId) } label: {
            MailThreadRow(thread: MailThreadItem(projectThread: thread), isSelected: selected == thread.threadId)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacMailIdentifiers.projectRowPrefix + thread.threadId)
    }

    /// A click with ⌘ or ⌥ opens the conversation elsewhere, as it does on any row.
    func open(_ threadId: String) {
        let disposition = MacDisposition.requested ?? .current
        guard disposition == .current else {
            navigator.open(.projectMail(projectId: projectId, spaceId: spaceId, thread: threadId), disposition)
            return
        }
        store.send(.open(threadId: threadId))
    }

    @ViewBuilder
    func conversation(goesBack: Bool) -> some View {
        Group {
            if let selected {
                ProjectMailConversation(
                    projectId: projectId, spaceId: spaceId, threadId: selected, models: models
                ) { self.selected = nil }
                    .id(selected)
            } else {
                MacStatusView(.empty(title: Text("mail.pick", bundle: .module), symbol: "envelope"))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .macPageBar {
            if goesBack {
                Button { selected = nil } label: {
                    Label { Text("mail.back", bundle: .module) } icon: { Image(systemName: "chevron.left") }
                }
                .macButton(.quiet)
                .accessibilityIdentifier(MacMailIdentifiers.back)
                .padding(.horizontal, MacMetrics.Spacing.small)
                .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            }
        }
    }
}

// MARK: - Keys
extension ProjectMailPage {

    /// The conversation a key moves to from `selected` in a list of `threads`, or nil for a key that does not move.
    static func thread(after press: MacKeyPress, from selected: String?, in threads: [ProjectMailThreadItem])
        -> String? {
        guard !threads.isEmpty, let step = MailKeys.step(press, count: threads.count) else { return nil }
        let current = threads.firstIndex { $0.threadId == selected }
        let next = current.map { $0 + step } ?? (step > 0 ? 0 : threads.count - 1)
        return threads[min(max(next, 0), threads.count - 1)].threadId
    }

    private func handle(_ press: MacKeyPress) -> Bool {
        guard let next = Self.thread(after: press, from: selected, in: store.state.threads) else { return false }
        selected = next
        return true
    }
}

// MARK: - Rows
extension MailThreadItem {

    /// A conversation of a project's mail in the row of the person's mail: nothing is unread or flagged there, and who
    /// added it stands where the mailbox does.
    init(projectThread thread: ProjectMailThreadItem) {
        self.init(
            threadId: thread.threadId,
            subject: thread.subject,
            lastMessageAt: thread.lastMessageAt,
            senderName: thread.senderName,
            senderAddress: thread.senderAddress,
            messageCount: thread.messageCount,
            preview: thread.preview,
            hasAttachment: thread.hasAttachment,
            mailboxNames: thread.addedByName.map { [mailText("projectMail.addedBy %@", $0)] } ?? [],
            projectName: thread.subprojectName,
            fromSubproject: thread.subprojectName != nil
        )
    }
}
