import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A collection of any database: its name, the filters the server declares for it, and its items as a table, tiles or
/// a board. Projects, People, Companies, Events and Files are this one page over different targets.
struct MacCollectionPage: View {

    // MARK: - Dependencies
    private let target: CollectionTarget
    @StateObject private var store: CollectionStore
    @StateObject private var sessions = ItemSessions()
    @StateObject private var uploads = UploadQueue()
    @StateObject private var dragState = CollectionDragState()
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.screenModels)
    private var models
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    @State private var attempts = 0
    @State private var cursor = TableCursor()
    @State private var collapsed: Set<String> = []
    @State private var preferences = TableColumnPreferences()
    /// The database whose kept layout is applied; until then a layout is what the read gave, not a choice.
    @State private var restored: String?
    @State private var panels = CollectionPanels()
    @State private var isNaming = false
    @State private var isImporting = false
    @State private var isSearching = false
    @State private var isDropping = false
    @State private var deletion: PendingDeletion?
    /// What becomes of the item that is being created.
    @State private var creation: PendingCreation?

    // MARK: - Init
    init(target: CollectionTarget, models: any ScreenModelFactory) {
        self.target = target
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
            .modifier(LaunchRetry(isMissing: isMissing, attempts: $attempts) { store.send(.retry) })
            .refreshesInBackground(every: nil) { store.send(.refresh) }
            .onChange(of: isActive) { _, isActive in if isActive { store.send(.refresh) } }
            .onChange(of: store.state.header) { _, header in remember(header) }
            .onChange(of: store.state.creating) { _, isCreating in uploads.follow(isCreating, send: store.send) }
            .onChange(of: preferences) { _, preferences in ColumnStorage.save(preferences, for: columnsKey) }
            .onChange(of: store.state.search) { cursor.place(at: nil) }
            .onChange(of: store.state.layout) { _, layout in
                if restored == columnsKey { ColumnStorage.keep(layout, for: restored) }
            }
            .onChange(of: columnsKey, initial: true) { _, key in
                guard let key else { return }
                restored = key
                preferences = ColumnStorage.load(for: key)
                if let kept = ColumnStorage.layout(for: key), kept != store.state.layout {
                    store.send(.selectLayout(kept))
                }
            }
            .modifier(CollectionAlerts(state: store.state, deletion: $deletion, uploads: uploads, send: store.send))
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
        case .error where state.failure == .notFound && LaunchRetry.isPending(attempts): MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content, .empty:
            VStack(spacing: 0) {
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
                items(state)
            }
            .overlay(alignment: .bottom) { selectionBar(state) }
            .modifier(FileDrop(isEnabled: state.canUpload, isTargeted: $isDropping) { urls in
                uploads.add(urls, send: store.send)
            })
            .fileImporter(isPresented: $isImporting, allowedContentTypes: [.item], allowsMultipleSelection: true) {
                if case .success(let urls) = $0 { uploads.add(urls, send: store.send) }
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
                }
            case .gallery: CollectionGalleryView(state: state, cursor: $cursor, page: page)
            case .board: CollectionBoardView(state: state, dragState: dragState, panels: $panels, page: page)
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
        } else if state.canUpload {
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
                action: state.canCreate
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
                .padding(.bottom, 18)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    func enterItems() {
        let first = store.state.sections.lines(collapsed: collapsed).lazy.compactMap(\.row).first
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

    /// The item whose collection this is, when it hangs on one.
    var breadcrumb: [MacCrumb] {
        guard let id = target.ownerItemId, let name = CollectionTitleHints.itemTitle(id: id) else { return [] }
        return [MacCrumb(name, destination: .project(id: id))]
    }

    var isMissing: Bool { store.state.phase == .error && store.state.failure == .notFound }

    var columnsKey: String? { store.state.header.map { $0.key ?? $0.databaseId } }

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
        if state.canCreate || state.canUpload {
            commands.append(MacCommand(
                "collections.new",
                title: String(localized: state.canUpload ? "collection.upload" : "collection.new", bundle: .module),
                symbol: "plus",
                menu: .file,
                shortcut: MacShortcut("n", [.command, .option])
            ) { if state.canUpload { isImporting = true } else { isNaming = true } })
        }
        for layout in state.layouts where state.layouts.count > 1 {
            commands.append(MacCommand(
                "collections.layout.\(layout)",
                title: layout.name,
                symbol: layout.symbol,
                menu: .view,
                isOn: layout == state.layout
            ) { store.send(.selectLayout(layout)) })
        }
        return commands
    }
}

// MARK: - Actions
private extension MacCollectionPage {

    var page: CollectionPageActions {
        CollectionPageActions(
            send: store.send,
            open: open,
            look: look,
            preview: preview,
            edit: edit,
            delete: delete,
            create: { title, place in
                creation = PendingCreation(place, of: store.state)
                store.send(.write(.create(title: title)))
            }
        )
    }

    var databaseKey: String? { store.state.header?.key }

    func open(_ row: CollectionRow, _ disposition: MacDisposition?) {
        CollectionTitleHints.rememberItem(id: row.id, title: row.title)
        if databaseKey == DatabaseKey.projects { MacProjectColors.shared.remember([row.id: row.color]) }
        let destination = MacDestination.item(id: row.id, databaseKey: databaseKey)
        if let disposition { navigator.open(destination, disposition) } else { navigator.follow(destination) }
    }

    func look(_ row: CollectionRow) {
        let file = store.state.table?.cells[row.id]?.first { if case .blob = $0.value.content { true } else { false } }
        if databaseKey == DatabaseKey.files, let file { preview(row.id, file.key) } else { open(row, .peek) }
    }

    func preview(_ id: String, _ propertyKey: String) {
        guard let session = sessions.session(id, databaseKey: databaseKey, models: models) else { return }
        session.whenRead { $0.send(.preview(.load(propertyKey: propertyKey))) }
    }

    /// The status of one project goes through the project's own screen model, which offers to close its subprojects
    /// too; every other value is written from here and shows at once. A multi-select of several items gains and loses
    /// what changed in `edited`, and each item keeps its other choices.
    func edit(_ edit: ItemAction.Edit, _ ids: [String], _ edited: String?) {
        if databaseKey == DatabaseKey.projects, ids.count == 1, case .setChoices("status", _) = edit,
            let session = sessions.session(ids[0], databaseKey: databaseKey, models: models) {
            session.edits.save(edit, in: session.store)
        } else if ids.count > 1, let edited, case .setChoices(let key, let keys) = edit, let table = store.state.table,
            table.columns.contains(where: { $0.propertyKey == key && $0.kind == .multiSelect }) {
            let held = Set(table.heldKeys(of: key, in: edited))
            table.choices(
                adding: Set(keys).subtracting(held),
                removing: held.subtracting(keys),
                of: key,
                for: ids
            ).forEach { store.send(.table($0)) }
        } else if let action = CollectionAction.Table(edit, itemIds: ids) {
            store.send(.table(action))
        }
    }

    /// One item says what its deletion reaches; several are only counted.
    func delete(_ ids: [String], _ title: String) {
        if ids.count == 1, let session = sessions.session(ids[0], databaseKey: databaseKey, models: models) {
            session.whenRead { $0.send(.deletion(.request)) }
        } else if !ids.isEmpty {
            deletion = PendingDeletion(ids: ids)
        }
    }

    func route(_ effect: CollectionEffect) {
        switch effect {
        case .openItem(let id, let databaseKey):
            guard let creation else { return }
            self.creation = nil
            if creation.opens {
                let destination = MacDestination.item(id: id, databaseKey: databaseKey)
                navigator.open(destination, destination.naturalDisposition)
            }
            place(id, in: creation)
        case .close: navigator.leave()
        }
    }

    /// Gives an item made in a section the section's value, through the item itself, because the list need not show it.
    func place(_ id: String, in creation: PendingCreation) {
        guard let property = creation.property, let value = creation.value,
            let session = sessions.session(id, databaseKey: databaseKey, models: models) else { return }
        session.edits.save(.setChoices(propertyKey: property, keys: [value]), in: session.store)
    }
}

/// An item that is being created.
private struct PendingCreation {

    /// Whether the item opens once it is made; one added in a row of the table does not.
    let opens: Bool
    /// The property and the value of the section it is added to.
    var property: String?
    var value: String?

    init(_ place: CollectionPageActions.CreationPlace, of state: CollectionState) {
        switch place {
        case .page: opens = true
        case .row: opens = false
        case .section(let section):
            opens = false
            guard section.kind == .option else { return }
            property = state.sectionPropertyKey
            value = section.key
        }
    }
}

// MARK: - Targets
private extension CollectionTarget {

    /// The project the collection hangs on.
    var ownerItemId: String? {
        switch self {
        case .whole: nil
        case .ofItem(_, _, let itemId, _): itemId
        case .matching(_, _, _, let subtreeOf): subtreeOf
        }
    }
}

/// The columns and the layout of each database as the person left them on this Mac.
private enum ColumnStorage {

    private static func key(_ database: String) -> String { "collections.columns." + database }

    static func load(for database: String) -> TableColumnPreferences {
        UserDefaults.standard.data(forKey: key(database))
            .flatMap { try? JSONDecoder().decode(TableColumnPreferences.self, from: $0) } ?? TableColumnPreferences()
    }

    static func layout(for database: String) -> CollectionLayout? {
        let name = UserDefaults.standard.string(forKey: "collections.layout." + database)
        return [CollectionLayout.list, .gallery, .board].first { "\($0)" == name }
    }

    static func keep(_ layout: CollectionLayout, for database: String?) {
        guard let database else { return }
        UserDefaults.standard.set("\(layout)", forKey: "collections.layout." + database)
    }

    static func save(_ preferences: TableColumnPreferences, for database: String?) {
        guard let database, let data = try? JSONEncoder().encode(preferences) else { return }
        UserDefaults.standard.set(data, forKey: key(database))
    }
}
