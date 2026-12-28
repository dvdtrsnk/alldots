import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A collection of any database: its name, the filters the server declares for it, and its items as a table, tiles or
/// a board. Projects, People, Companies, Events and Files are this one page over different targets.
struct MacCollectionPage: View {

    // MARK: - Dependencies
    private let target: CollectionTarget
    /// The tenant of the page, `nil` for the person's own.
    private let spaceId: String?
    @StateObject private var store: CollectionStore
    @StateObject private var sessions = ItemSessions()
    @StateObject private var uploads = UploadQueue()
    @StateObject private var work = CollectionWork()
    @Environment(\.macPageContext)
    private var context
    private let sharedDeletion: MacSharedProjectDeletion
    @StateObject private var dragState = CollectionDragState()
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.screenModels)
    private var models
    @Environment(\.macPageIsActive)
    private var isActive

    /// The path names the project a restored collection belongs to as soon as the shell has read the projects.
    @ObservedObject private var projects = MacProjectColors.shared

    // MARK: - State
    @State private var cursor = TableCursor()
    @State private var collapsed: Set<String> = []
    @State private var preferences = TableColumnPreferences()
    @State private var panels = CollectionPanels()
    @State private var isNaming = false
    @State private var isImporting = false
    @State private var isSearching = false
    @State private var isDropping = false
    @State private var deletion: PendingDeletion?
    /// Where an item the shared layer was asked to open is to open, once it says which one it is.
    @State private var openings: [Opening] = []

    // MARK: - Init
    /// - Parameters:
    ///   - models: The models of the tenant of the page.
    ///   - sharing: The models that tell how a project is shared.
    init(
        target: CollectionTarget, spaceId: String? = nil, models: any ContentScreenModelFactory,
        sharing: any ScreenModelFactory
    ) {
        self.target = target
        self.spaceId = spaceId
        sharedDeletion = MacSharedProjectDeletion(models: sharing)
        _store = StateObject(wrappedValue: {
            let store = CollectionStore(models.makeCollection(target: target))
            store.send(.table(.show))
            return store
        }())
    }

    // MARK: - Body
    var body: some View {
        content
            .background { ItemSessionHost(sessions: sessions) }
            .macPage(title: title, icon: icon, breadcrumb: breadcrumb)
            .macCommands(commands)
            .observing(store) { route($0) }
            .refreshesInBackground(every: nil) { store.send(.refresh) }
            .onChange(of: isActive) { _, isActive in if isActive { store.send(.refresh) } }
            .onChange(of: store.state.header) { _, header in remember(header) }
            .onChange(of: store.state.writeFailure) { _, failure in if failure == nil { reopenRefused() } }
            .onChange(of: preferences) { _, preferences in work.storage.save(preferences, for: store.state.storageKey) }
            .onChange(of: store.state.search) { cursor.place(at: nil) }
            // Also after a read that failed and was tried again, which starts with the collection's own layout.
            .onChange(of: store.state.storageKey, initial: true) { _, key in
                guard let key else { return }
                preferences = work.storage.load(for: key)
                work.restoreLayout(of: store)
            }
            .modifier(CollectionAlerts(state: store.state, deletion: $deletion, uploads: uploads, send: send))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCollectionsIdentifiers.page)
    }
}

// MARK: - Subviews
private extension MacCollectionPage {

    @ViewBuilder var content: some View {
        let state = store.state
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error where spaceId != nil && state.failure == .notFound:
            ItemGoneView { navigator.open(.allProjects) }
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content, .empty:
            // One bar over every layout, so that the search in it keeps the keyboard whatever it finds.
            Group { items(state) }.macPageBar {
                CollectionHeaderView(
                    state: state,
                    title: title ?? "",
                    icon: icon,
                    preferences: $preferences,
                    isSearching: $isSearching,
                    isNaming: $isNaming,
                    isImporting: $isImporting,
                    uploads: uploads,
                    page: page,
                    enterItems: enterItems
                )
            }
            .overlay(alignment: .bottom) { selectionBar(state) }
            .modifier(FileDrop(isEnabled: state.offersUpload, isTargeted: $isDropping) { urls in
                uploads.add(urls, to: store)
            })
            .holdsScreen(isImporting)
            .fileImporter(isPresented: $isImporting, allowedContentTypes: [.item], allowsMultipleSelection: true) {
                if case .success(let urls) = $0 { uploads.add(urls, to: store) }
            }
        }
    }

    @ViewBuilder
    func items(_ state: CollectionState) -> some View {
        if state.phase == .empty, state.layout != .board, !state.sections.contains(where: { !$0.rows.isEmpty }) {
            empty(state)
        } else {
            switch state.layout {
            case .list:
                if let table = state.table {
                    CollectionTableView(
                        state: state,
                        table: table,
                        sessions: sessions,
                        dragState: dragState,
                        cursor: $cursor,
                        collapsed: $collapsed,
                        preferences: $preferences,
                        panels: $panels,
                        page: page
                    )
                    .macKeepsClearOfBars()
                }
            case .gallery: CollectionGalleryView(state: state, cursor: $cursor, page: page)
            case .board:
                CollectionBoardView(state: state, dragState: dragState, page: page).macKeepsClearOfBars()
            }
        }
    }

    @ViewBuilder
    func empty(_ state: CollectionState) -> some View {
        if !state.search.isEmpty {
            MacStatusView(.empty(title: Text("picker.empty", bundle: .module), symbol: "magnifyingglass"))
        } else if state.activeFilterCount > 0 {
            MacStatusView(.empty(
                title: Text("collection.empty.filtered", bundle: .module),
                symbol: "line.3.horizontal.decrease",
                action: .init(Text("filter.clear", bundle: .module)) { store.send(.filter(.clearAll)) }
            ))
        } else if state.offersUpload {
            MacStatusView(.empty(
                title: Text("collection.empty", bundle: .module),
                message: Text("collection.empty.upload", bundle: .module),
                symbol: icon?.symbol ?? "tray",
                action: .init(Text("collection.upload", bundle: .module)) { isImporting = true }
            ))
        } else {
            MacStatusView(.empty(
                title: Text("collection.empty", bundle: .module),
                symbol: icon?.symbol ?? "tray",
                action: state.offersNew
                    ? .init(Text("collection.new", bundle: .module)) { isNaming = true }
                    : nil
            ))
        }
    }

    @ViewBuilder
    func selectionBar(_ state: CollectionState) -> some View {
        let ids = selectedIds
        if !ids.isEmpty, state.layout == .list {
            CollectionSelectionBar(state: state, ids: ids, page: page) { cursor.clearSelection() }
                .padding(.bottom, CollectionMetrics.barMargin)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    func enterItems() {
        let first = store.state.sections.lines(collapsed: collapsed).lazy.compactMap(\.row).first { !$0.isDimmed }
        cursor.place(at: first.map { .init(row: $0.ref, column: TableCursor.title) })
    }

    var selectedIds: [String] {
        cursor.ids(in: store.state.sections.flatMap(\.tableRows).map(\.ref))
    }
}

// MARK: - Page
private extension MacCollectionPage {

    /// The name of the collection, or the one it had when it was last seen while its first read is still out.
    var title: String? { store.state.header?.name ?? CollectionTitleHints.title(for: target) }

    var icon: MacPageIcon? {
        guard let header = store.state.header else { return nil }
        if header.key == DatabaseKey.projects { return MacDestination.allProjects.kindIcon }
        let symbol = DatabaseKey.symbol(icon: header.icon, key: header.key)
        return MacPageIcon(symbol: symbol, hex: header.color)
    }

    /// The project whose collection this is, when it hangs on one.
    var breadcrumb: [MacCrumb] {
        let filtered = target.filteredItemId.flatMap { projects.icon(of: $0) == nil ? nil : $0 }
        guard let id = target.ownerItemId ?? filtered else { return [] }
        guard let name = CollectionTitleHints.itemTitle(id: id) else { return [] }
        return [MacCrumb(name, destination: .project(id: id, spaceId: spaceId))]
    }

    func remember(_ header: CollectionHeader?) {
        guard let header else { return }
        CollectionTitleHints.remember(title: header.name, keys: [header.key, header.databaseId])
    }

    var commands: [MacCommand] {
        let state = store.state
        guard state.phase == .content || state.phase == .empty else { return [] }
        var commands = [
            MacCommand(
                "collections.find",
                title: String(localized: "command.find", bundle: .module),
                symbol: "magnifyingglass",
                menu: .edit,
                shortcut: MacShortcut("f")
            ) { isSearching = true }
        ]
        if state.offersNew || state.offersUpload {
            commands.append(MacCommand(
                "collections.new",
                title: String(localized: state.offersUpload ? "collection.upload" : "collection.new", bundle: .module),
                symbol: "plus",
                menu: .file,
                shortcut: MacShortcut("n", [.command, .option])
            ) { if state.offersUpload { isImporting = true } else { isNaming = true } })
        }
        for layout in state.layouts where state.layouts.count > 1 {
            commands.append(MacCommand(
                "collections.layout.\(layout)",
                title: layout.name,
                symbol: layout.symbol,
                menu: .view,
                isOn: layout == state.layout
            ) { send(.selectLayout(layout)) })
        }
        return commands
    }
}

// MARK: - Actions
private extension MacCollectionPage {

    var page: CollectionPageActions {
        CollectionPageActions(
            spaceId: spaceId,
            send: send,
            open: open,
            look: look,
            preview: preview,
            edit: { edit, ids, edited in work.edit(edit, of: ids, on: edited, in: store) },
            delete: delete,
            create: { title, place in work.create(title, at: place, in: store) },
            refusedTitle: work.refusedTitle
        )
    }

    func send(_ action: CollectionAction) { work.send(action, to: store) }

    /// The session of the item `id`, in the tenant of its row.
    func session(_ id: String) -> ItemSessions.Session? {
        let tenant = tenant(of: store.state.row(id)?.spaceId)
        return sessions.session(id, databaseKey: databaseKey, spaceId: tenant, models: models)
    }

    func tenant(of named: String?) -> String? { itemTenant(named, databaseKey: databaseKey, in: spaceId) }

    var databaseKey: String? { store.state.header?.key }

    func open(_ row: CollectionRow, _ disposition: MacDisposition?) {
        CollectionTitleHints.rememberItem(id: row.id, title: row.title)
        if databaseKey == DatabaseKey.projects { MacProjectColors.shared.remember([row.id: row.color]) }
        // The person's own health record in a shared project opens as the original, which the shared layer finds.
        if spaceId != nil, databaseKey == "healthRecords" {
            // The keys held at the click; by the time of the answer they are released.
            openings.append(Opening(disposition: disposition ?? MacDisposition.requested))
            return send(.openItem(id: row.id))
        }
        let destination = MacDestination.item(
            id: row.id, databaseKey: databaseKey, spaceId: tenant(of: row.spaceId)
        )
        show(destination, disposition)
    }

    private func show(_ destination: MacDestination, _ disposition: MacDisposition?) {
        if let disposition { navigator.open(destination, disposition) } else { navigator.follow(destination) }
    }

    func look(_ row: CollectionRow) {
        let file = store.state.table?.cells[row.id]?.first { if case .blob = $0.value.content { true } else { false } }
        if databaseKey == DatabaseKey.files, let file { preview(row.id, file.key) } else { open(row, .peek) }
    }

    func preview(_ id: String, _ propertyKey: String) {
        session(id)?.whenRead { $0.send(.preview(.load(propertyKey: propertyKey))) }
    }

    /// What the list calls the row `id`, for a deletion that was asked for without a name.
    private func rowTitle(_ id: String) -> String { store.state.row(id)?.title ?? "" }

    func route(_ effect: CollectionEffect) {
        switch effect {
        case .openItem(let id, let databaseKey, let named):
            // The shared layer names the tenant; none is the person's own.
            let destination = MacDestination.item(id: id, databaseKey: databaseKey, spaceId: named)
            // Every click is answered once, so a click keeps its own way of opening while an earlier one waits.
            if !openings.isEmpty {
                let asked = openings.removeFirst()
                return navigator.open(destination, asked.disposition ?? destination.naturalDisposition)
            }
            let made = work.created(id) {
                sessions.session($0, databaseKey: self.databaseKey, spaceId: named, models: models)
            }
            guard made?.opens == true else { return }
            navigator.open(destination, destination.naturalDisposition)
        case .createRefused: work.creationRefused()
        case .close: navigator.leave()
        }
    }

    /// The panel an item was refused from comes back with its name, once the person has read why.
    func reopenRefused() {
        switch work.takeReopening() {
        case .page: isNaming = true
        case .section(let id, _): panels.adding = id
        case .row, nil: break
        }
    }
}

private struct Opening {

    /// Nil for the way a plain click opens.
    let disposition: MacDisposition?
}

// MARK: - Deleting
extension MacCollectionPage {

    /// One item says what its deletion reaches; several are only counted.
    func delete(_ ids: [String], _ title: String) {
        guard !store.state.keptFromDeletion(ids) else { return }
        // One who can only read a shared project can leave it from its root, and delete nothing else.
        guard store.state.offersDeletion(ids) else { return }
        if ids.count == 1, databaseKey == DatabaseKey.projects {
            // The list stays when a shared project goes; only the page of an item leaves.
            // A page outside a shell is never told that it left.
            let page = context ?? MacPageContext(destination: .allProjects, placement: .tab)
            let tenant = tenant(of: store.state.row(ids[0])?.spaceId)
            page.deleteProject(
                ids[0], title: title.isEmpty ? rowTitle(ids[0]) : title, with: sharedDeletion,
                share: { [navigator] in navigator.showSharing(projectId: ids[0]) },
                ordinary: { [sessions, databaseKey, models] in
                    sessions.session(ids[0], databaseKey: databaseKey, spaceId: tenant, models: models)?
                        .whenRead { $0.send(.deletion(.request)) }
                },
                gone: {}
            )
        } else if ids.count == 1, let session = session(ids[0]) {
            session.whenRead { $0.send(.deletion(.request)) }
        } else if !ids.isEmpty {
            deletion = PendingDeletion(ids: ids, rows: ids.compactMap(store.state.row))
        }
    }
}

// MARK: - Preview
#Preview("Table with a shared project") { sharedProjectsPreview(.list) }

#Preview("Gallery with a shared project") { sharedProjectsPreview(.gallery) }

#Preview("Board with a shared project") { sharedProjectsPreview(.board) }

@MainActor
private func sharedProjectsPreview(_ layout: CollectionLayout) -> some View {
    let rows = [
        CollectionRow(
            id: "c", title: "Cottage", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
            isShared: true
        ),
        CollectionRow(id: "h", title: "Home", group: nil, date: nil, subtitle: [], fileType: nil)
    ]
    let state = CollectionState(
        phase: .content,
        header: CollectionHeader(
            databaseId: "db", key: "projects", name: "Projects", icon: nil, color: nil, searchPlaceholder: nil
        ),
        layouts: [.list, .gallery, .board],
        layout: layout,
        sections: [CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: rows)],
        table: CollectionTable(titleKey: "name", titleName: "Name", columns: [], cells: [:]),
        unavailableProjects: ["Garden"]
    )
    let models = ScriptedScreenModelFactory()
    models.collection = { _ in ScriptedCollectionScreenModel(state: state) }
    return MacCollectionPage(
        target: .whole(databaseKey: "projects", databaseId: nil), models: models, sharing: models
    )
    .environment(\.screenModels, models)
    .frame(width: 900, height: 600)
}
