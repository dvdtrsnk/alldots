import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The mail: the mailboxes, the threads of one list and the conversation, side by side as far as the page is wide.
struct MailPage: View {

    // MARK: - Dependencies
    @StateObject private var folders: MailFoldersStore
    @StateObject private var workspace: MailWorkspace
    @StateObject private var drafts: MailDraftsStore

    // MARK: - Init
    init(place: MailPlace, models: any ScreenModelFactory) {
        _folders = StateObject(wrappedValue: ScreenStore(models.makeMailFolders()))
        _drafts = StateObject(wrappedValue: ScreenStore(models.makeMailDrafts()))
        _workspace = StateObject(wrappedValue: MailWorkspace(place: place, models: models))
    }

    // MARK: - Body
    var body: some View {
        MailPageContent(folders: folders, workspace: workspace, drafts: drafts)
            .observing(folders)
            .observing(drafts)
    }
}

/// The page over what it shows now.
private struct MailPageContent: View {

    // MARK: - Dependencies
    @ObservedObject var folders: MailFoldersStore
    @ObservedObject var workspace: MailWorkspace
    @ObservedObject var drafts: MailDraftsStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.mailComposer)
    private var composer
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.controlActiveState)
    private var windowState

    // MARK: - State
    @AppStorage("mac.mail.folders.shown")
    private var showsFolders = true
    @AppStorage("mac.mail.folders.width")
    private var folderWidth = Double(MailColumns.folderDefault)
    @AppStorage("mac.mail.list.width")
    private var listWidth = Double(MailColumns.listDefault)
    /// The folders over the list, where the page has no room for their column.
    @State private var floatsFolders = false
    @State private var width: CGFloat = 0
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            columns(MailColumns(
                width: proxy.size.width,
                showsFolders: showsFolders,
                folderWidth: folderWidth,
                listWidth: listWidth
            ))
            .onChange(of: proxy.size.width, initial: true) { _, new in
                width = new
                if MailColumns.fitsFolders(new) { floatsFolders = false }
            }
        }
        .macPage(title: workspace.place.title ?? mailText("mail.title"), breadcrumb: breadcrumb, actions: {
            MailToolbar(face: face) { perform($0) }
        }, menu: { menu })
        .macCommands(commands)
        .macSempSubject(subject)
        .onMacKeyDown(handle)
        .observing(threads)
        .onChange(of: threads.state) { old, new in workspace.listChanged(from: old, to: new) }
        .onChange(of: threads.state.actionFailed) { _, failed in if failed { workspace.refused() } }
        .onChange(of: workspace.cursor) { _, _ in workspace.moved() }
        .onChange(of: isActive && windowState != .inactive, initial: true) { _, isWatched in
            workspace.isWatched = isWatched
        }
        .onChange(of: isActive) { _, active in if active { refreshLists() } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.page)
    }
}

// MARK: - Columns
private extension MailPageContent {

    @ViewBuilder
    func columns(_ columns: MailColumns) -> some View {
        HStack(spacing: 0) {
            if let folderColumn = columns.folders {
                folderList.frame(width: folderColumn)
                MailColumnDivider(
                    width: $folderWidth, range: MailColumns.folderRange, standard: MailColumns.folderDefault
                )
            }
            if let list = columns.list {
                listColumn.frame(width: list)
                MailColumnDivider(width: $listWidth, range: MailColumns.listRange, standard: MailColumns.listDefault)
                conversation(goesBack: false).frame(maxWidth: .infinity)
            } else if open != nil {
                conversation(goesBack: true)
            } else {
                listColumn
            }
        }
        .overlay(alignment: .leading) {
            if floatsFolders && columns.folders == nil { floatingFolders }
        }
        .animation(MacMetrics.panelAnimation, value: floatsFolders)
    }

    var folderList: some View {
        MailFolderColumn(
            store: folders, drafts: drafts.state.drafts.count, place: workspace.place, show: show, move: drop
        )
    }

    var floatingFolders: some View {
        ZStack(alignment: .leading) {
            Button { floatsFolders = false } label: { Color.clear.contentShape(.rect) }
                .buttonStyle(.plain)
                .focusable(false)
                .accessibilityHidden(true)
            folderList
                .frame(width: 230)
                .clipShape(.rect(cornerRadius: MacMetrics.Radius.large))
                .macGlass(.sidebar, in: .rect(cornerRadius: MacMetrics.Radius.large))
                .padding(MacMetrics.Spacing.small)
                .transition(.move(edge: .leading))
        }
    }

    var listColumn: some View {
        Group {
            if workspace.place.isDrafts {
                MailDraftList(store: drafts)
            } else {
                MailThreadList(
                    workspace: workspace, folderPurpose: folderPurpose, drafts: folderDrafts,
                    addAccount: addAccount, perform: perform
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .macPageBar {
            MailListHeader(
                store: threads,
                isSearching: $isSearching,
                narrows: !workspace.place.isDrafts,
                toggleFolders: toggleFolders
            )
            .id(workspace.place)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.list)
    }

    @ViewBuilder
    func conversation(goesBack: Bool) -> some View {
        Group {
            let selected = workspace.cursor.selected.count
            if selected > 1 {
                MailSelectionView(count: selected, face: face, perform: { perform($0) })
            } else if let open {
                MailConversationView(
                    store: open.store,
                    drafts: drafts.state.drafts.filter { $0.threadId == open.id },
                    onClose: { workspace.clearSelection() }
                )
                .id(open.id)
            } else {
                MacStatusView(.empty(title: Text("mail.pick", bundle: .module), symbol: "envelope"))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .macPageBar {
            if goesBack {
                Button { workspace.clearSelection() } label: {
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

// MARK: - Header
private extension MailPageContent {

    var threads: MailThreadsStore { workspace.threads }

    var open: MailOpenThread? { workspace.open }

    /// The open conversation while it is the one selected: the arrows are ahead of it for a moment.
    var shown: MailOpenThread? { open.flatMap { workspace.targets == [$0.id] ? $0 : nil } }

    /// What the header, the menus and the keys act on.
    var face: MailFace {
        let targets = Set(workspace.targets)
        return MailFace(
            rows: workspace.rows.filter { targets.contains($0.id) },
            folderPurpose: folderPurpose,
            open: shown?.store.state
        )
    }

    /// The project a list started with, which the list belongs to.
    var breadcrumb: [MacCrumb] {
        guard let id = workspace.place.start.projectId, let name = threads.state.projectName else { return [] }
        return [MacCrumb(name, destination: .project(id: id))]
    }

    var subject: SempTarget? {
        let targets = workspace.targets
        return targets.count == 1 ? workspace.rows.first { $0.id == targets[0] }?.sempTarget : nil
    }

    @ViewBuilder var menu: some View {
        ForEach([MailCommand.addTask, .openPage, .openTab, .openWindow], id: \.self) { command in
            Button { perform(command) } label: {
                Label { Text(verbatim: command.title(face)) } icon: { Image(systemName: command.symbol(face)) }
            }
            .disabled(!command.isEnabled(face))
        }
        Divider()
        Button(action: refresh) {
            Label { Text("mail.refresh", bundle: .module) } icon: { Image(systemName: "arrow.clockwise") }
        }
        Button { navigator.open(.settings(.internetAccounts)) } label: {
            Label { Text("mail.folders.manage", bundle: .module) } icon: { Image(systemName: "person.crop.circle") }
        }
    }

    var commands: [MacCommand] {
        let compose = MacCommand(
            "mail.compose", title: mailText("mail.compose"), symbol: "square.and.pencil", shortcut: MacShortcut("n")
        ) { composer() }
        let view = [
            MacCommand("mail.search", title: mailText("mail.search.command"), menu: .view, shortcut: MacShortcut("f")) {
                isSearching = true
            },
            MacCommand("mail.folders", title: mailText("mail.folders"), menu: .view) { toggleFolders() },
            MacCommand("mail.refresh", title: mailText("mail.refresh"), menu: .view) { refresh() }
        ]
        return [compose] + MailCommand.menuCommands(face) { perform($0) } + view
    }

    /// The keys of a Mac list and the single keys of mail. Escape is the peek's while one thread is selected.
    func handle(_ press: MacKeyPress) -> Bool {
        if floatsFolders, press.key == .escape {
            floatsFolders = false
            return true
        }
        guard !workspace.place.isDrafts else { return false }
        let ids = workspace.rows.map(\.id)
        if let step = MailKeys.step(press, count: ids.count) {
            workspace.cursor.move(step, in: ids, extending: press.isShift)
            return true
        }
        switch press.key {
        case .character("a") where press.isCommand: workspace.cursor.selectAll(in: ids)
        case .escape where workspace.cursor.selected.count > 1: workspace.cursor.clear()
        case .return where press.isPlain && workspace.targets.count == 1: perform(.openPage)
        case .upArrow, .downArrow, .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete, .home,
             .end, .pageUp, .pageDown, .character: return command(press)
        }
        return true
    }

    private func command(_ press: MacKeyPress) -> Bool {
        guard let command = MailKeys.command(press, face: face), command.isEnabled(face) else { return false }
        perform(command)
        return true
    }

    /// What a person without any account can do about the empty list.
    var addAccount: (@MainActor () -> Void)? {
        guard folders.state.phase == .content, folders.state.accounts.isEmpty else { return nil }
        return { navigator.open(.settings(.internetAccounts)) }
    }

    var folderPurpose: String? {
        let id = workspace.place.start.folderId
        return folders.state.accounts.flatMap(\.folders).first { $0.id == id }?.specialPurpose
    }

    /// The unsent drafts of the mailbox whose Drafts folder the list is of.
    var folderDrafts: MailDraftRows? {
        guard folderPurpose == "drafts" else { return nil }
        let mailboxId = workspace.place.start.mailboxId
        return MailDraftRows(store: drafts, drafts: drafts.state.drafts.filter { $0.mailboxId == mailboxId })
    }

    func toggleFolders() {
        if MailColumns.fitsFolders(width) { showsFolders.toggle() } else { floatsFolders.toggle() }
    }

    func refreshLists() {
        threads.send(.refresh)
        drafts.send(.refresh)
    }

    func refresh() {
        refreshLists()
        folders.send(.refresh)
        open?.store.send(.reload)
    }
}

// MARK: - Acting
private extension MailPageContent {

    func show(_ place: MailPlace) {
        floatsFolders = false
        if let requested = MacDisposition.requested, !place.isDrafts {
            navigator.open(.mail(place.start, title: place.title), requested)
        } else {
            workspace.show(place)
        }
    }

    /// Threads dropped on a folder; one of the selected ones brings the others along.
    func drop(_ dragged: [String], _ move: MailThreadMove) {
        let selected = workspace.targets
        workspace.move(dragged.allSatisfy(selected.contains) ? selected : dragged, move)
    }

    func perform(_ command: MailCommand) { perform(command, workspace.targets) }

    func perform(_ command: MailCommand, _ ids: [String]) {
        guard let first = ids.first else { return }
        let rows = workspace.rows.filter { ids.contains($0.id) }
        let face = MailFace(rows: rows, folderPurpose: folderPurpose)
        switch command {
        case .reply: shown?.store.send(.open(.reply(.reply)))
        case .replyAll: shown?.store.send(.open(.reply(.replyAll)))
        case .forward: shown?.store.send(.open(.reply(.forward)))
        case .archive: workspace.move(ids, .archive)
        case .restore: workspace.move(ids, .restore)
        case .trash: workspace.move(ids, .trash)
        case .toggleFlag: workspace.setFlagged(ids, !face.isFlagged)
        case .toggleRead: workspace.setRead(ids, face.isUnread)
        case .addTask: shown?.store.sendKeeping(.addTask)
        case .askSemp: navigator.showSemp(about: rows.map(\.sempTarget))
        case .openPage: navigator.open(.mailThread(id: first), .current)
        case .openTab: navigator.open(.mailThread(id: first), .newTab)
        case .openWindow: navigator.open(.mailThread(id: first), .newWindow)
        }
    }
}
