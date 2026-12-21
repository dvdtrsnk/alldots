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
    /// What an item that is being created is to become once it is made: opened, or put into a section.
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
            .background(Color(nsColor: .textBackgroundColor))
            .background { ItemSessionHost(sessions: sessions) }
            .macPage(title: title, icon: icon, breadcrumb: breadcrumb)
            .macCommands(commands)
            .observing(store) { route($0) }
            .onChange(of: store.state.header) { _, header in remember(header) }
            .onChange(of: store.state.creating) { _, isCreating in uploads.follow(isCreating, send: store.send) }
            .onChange(of: store.state.table?.cells.count) { placeCreated() }
            .onChange(of: preferences) { _, preferences in ColumnStorage.save(preferences, for: columnsKey) }
            .onChange(of: columnsKey, initial: true) { _, key in
                if let key { preferences = ColumnStorage.load(for: key) }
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
                    page: page
                )
                items(state)
            }
            .overlay(alignment: .bottom) { selectionBar(state) }
            .modifier(FileDrop(isEnabled: state.canUpload, isTargeted: $isDropping) { uploads.add($0, send: store.send) })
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
        let symbol = MacSymbols.collection(icon: header.icon, ownerModuleId: header.key ?? "")
        return MacPageIcon(symbol: symbol, hex: header.color)
    }

    /// The item whose collection this is, when it hangs on one.
    var breadcrumb: [MacCrumb] {
        guard let id = target.ownerItemId, let name = CollectionTitleHints.itemTitle(id: id) else { return [] }
        return [MacCrumb(name, icon: MacDestination.project(id: id).kindIcon, destination: .project(id: id))]
    }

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
            create: { title, section in
                creation = PendingCreation(opens: false, section: section?.key)
                store.send(.write(.create(title: title)))
            }
        )
    }

    var databaseKey: String? { store.state.header?.key }

    func open(_ row: CollectionRow, _ disposition: MacDisposition?) {
        CollectionTitleHints.rememberItem(id: row.id, title: row.title)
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
    /// too; every other value is written from here and shows at once.
    func edit(_ edit: ItemAction.Edit, _ ids: [String]) {
        if databaseKey == DatabaseKey.projects, ids.count == 1, case .setChoices("status", _) = edit,
            let session = sessions.session(ids[0], databaseKey: databaseKey, models: models) {
            session.edits.save(edit, in: session.store)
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
            if creation.opens {
                self.creation = nil
                navigator.open(.item(id: id, databaseKey: databaseKey))
            } else {
                self.creation?.id = id
                placeCreated()
            }
        case .close: navigator.leave()
        }
    }

    /// Gives an item made in a section the section's value, once the list holds the item.
    func placeCreated() {
        guard let creation, let id = creation.id, store.state.table?.cells[id] != nil else { return }
        self.creation = nil
        guard let key = creation.section, !key.isEmpty else { return }
        store.send(.moveToSection(itemId: id, fromSection: "", toSection: key))
    }
}

/// An item that is being created.
private struct PendingCreation {

    /// Whether the item opens once it is made.
    let opens: Bool
    let section: String?
    var id: String?
}

/// Items that wait for the person to say that they go to the trash.
struct PendingDeletion: Equatable {

    let ids: [String]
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

/// The columns of each database as the person left them on this Mac.
private enum ColumnStorage {

    private static func key(_ database: String) -> String { "collections.columns." + database }

    static func load(for database: String) -> TableColumnPreferences {
        UserDefaults.standard.data(forKey: key(database))
            .flatMap { try? JSONDecoder().decode(TableColumnPreferences.self, from: $0) } ?? TableColumnPreferences()
    }

    static func save(_ preferences: TableColumnPreferences, for database: String?) {
        guard let database, let data = try? JSONEncoder().encode(preferences) else { return }
        UserDefaults.standard.set(data, forKey: key(database))
    }
}

/// The refusals of the collection and the question before several items are deleted.
private struct CollectionAlerts: ViewModifier {

    // MARK: - Dependencies
    let state: CollectionState
    @Binding var deletion: PendingDeletion?
    @ObservedObject var uploads: UploadQueue
    let send: (CollectionAction) -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .alert(
                Text("collection.writeFailed", bundle: .module),
                isPresented: isShown(state.writeFailure != nil) { send(.dismissWriteFailure) },
                presenting: state.writeFailure
            ) { _ in dismissButton { send(.dismissWriteFailure) } } message: { failure in
                Text(verbatim: failure.kind.macMessage)
            }
            .alert(
                Text("collection.tree.refusal.title", bundle: .module),
                isPresented: isShown(state.tree?.refusal != nil) { send(.dismissWriteFailure) },
                presenting: state.tree?.refusal
            ) { _ in dismissButton { send(.dismissWriteFailure) } } message: { refusal in
                Text(refusal.messageKey, bundle: .module)
            }
            .alert(
                Text("collection.writeFailed", bundle: .module),
                isPresented: isShown(uploads.unreadable != nil) { uploads.unreadable = nil },
                presenting: uploads.unreadable
            ) { _ in dismissButton { uploads.unreadable = nil } } message: { name in
                Text(verbatim: String(
                    format: String(localized: "collection.upload.unreadable", bundle: .module),
                    locale: .current,
                    name
                ))
            }
            .alert(
                Text("collection.delete.title \(deletion?.ids.count ?? 0)", bundle: .module),
                isPresented: isShown(deletion != nil) { deletion = nil },
                presenting: deletion
            ) { deletion in
                Button(role: .destructive) { send(.table(.delete(itemIds: deletion.ids))) } label: {
                    Text("delete.confirm", bundle: .module)
                }
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacCollectionsIdentifiers.deleteConfirm)
                Button(role: .cancel) {} label: { Text("delete.cancel", bundle: .module) }
            } message: { _ in
                Text("collection.delete.message", bundle: .module)
            }
    }

    private func isShown(_ value: Bool, dismiss: @escaping () -> Void) -> Binding<Bool> {
        Binding(get: { value }, set: { if !$0 { dismiss() } })
    }

    private func dismissButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text("collection.writeFailed.ok", bundle: .module) }
    }
}

// MARK: - Refusals
private extension ProjectTreeRefusal {

    var messageKey: LocalizedStringKey {
        switch self {
        case .ownParent: "collection.tree.refusal.ownParent"
        case .systemNotNestable: "collection.tree.refusal.systemNotNestable"
        case .cycle: "collection.tree.refusal.cycle"
        case .depthExceeded: "collection.tree.refusal.depthExceeded"
        }
    }
}

/// Takes files from the Finder into a collection that is made of files.
private struct FileDrop: ViewModifier {

    let isEnabled: Bool
    @Binding var isTargeted: Bool
    let add: ([URL]) -> Void

    func body(content: Content) -> some View {
        content
            .dropDestination(for: URL.self) { urls, _ in
                let files = urls.filter(\.isFileURL)
                guard isEnabled, !files.isEmpty else { return false }
                add(files)
                return true
            } isTargeted: { isTargeted = $0 && isEnabled }
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.large)
                        .fill(Theme.Colors.appAccent.opacity(0.08))
                        .strokeBorder(Theme.Colors.appAccent, style: StrokeStyle(lineWidth: 2, dash: [8, 5]))
                        .overlay {
                            Label {
                                Text("collection.dropFiles", bundle: .module)
                            } icon: { Image(systemName: "arrow.down.doc") }
                                .font(MacTypography.sectionTitle)
                                .foregroundStyle(Theme.Colors.appAccent)
                        }
                        .padding(8)
                        .allowsHitTesting(false)
                }
            }
    }
}
