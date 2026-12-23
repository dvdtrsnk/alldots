import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The page of one item of any database, laid out as a Notion page: its mark and title, its properties, what is
/// connected to it and its own notes. A project, a book or a film and a file add what only they have.
struct MacItemPage: View {

    // MARK: - Dependencies
    private let itemId: String
    private let databaseKey: String?
    @StateObject private var store: ItemStore
    @StateObject private var edits = ItemEditQueue()
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    @State private var attempts = 0
    /// Where the modifier keys of the last click asked a related collection to open; its filter comes as an effect.
    @State private var requested: MacDisposition?

    // MARK: - Init
    init(itemId: String, databaseKey: String?, models: any ScreenModelFactory) {
        self.itemId = itemId
        self.databaseKey = databaseKey
        _store = StateObject(wrappedValue: ItemStore(models.makeItem(itemId: itemId, databaseKey: databaseKey)))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(title: title, icon: icon, breadcrumb: breadcrumb, actions: { headerActions }, menu: { menu })
            .macCommands(commands)
            .macSempSubject(subject)
            .itemAlerts(store)
            .filePreview(store, isInline: isFile)
            .observing(store) { route($0) }
            .modifier(LaunchRetry(isMissing: isMissing, attempts: $attempts) { store.send(.retry) })
            .refreshesInBackground { if isActive { store.send(.refresh) } }
            .onChange(of: isActive) { _, isActive in if isActive { store.send(.refresh) } }
            .onChange(of: store.state) { _, state in edits.follow(state, in: store) }
            .onChange(of: store.state.project, initial: true) { _, project in rememberColors(project) }
            .onChange(of: store.state.header?.title) { _, title in
                if let title { CollectionTitleHints.rememberItem(id: itemId, title: title) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCollectionsIdentifiers.itemPage)
    }
}

// MARK: - Subviews
private extension MacItemPage {

    @ViewBuilder var content: some View {
        let state = store.state
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error where state.failure == .notFound && LaunchRetry.isPending(attempts): MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content:
            if let details = Self.details(itemId: itemId, databaseKey: state.header?.databaseKey) {
                MacEmbeddedPage(details)
            } else if let header = state.header {
                ItemReadingPage(isNarrow: isNarrow) {
                    ItemPageContent(
                        state: state,
                        header: header,
                        store: store,
                        edits: edits,
                        isNarrow: isNarrow,
                        commit: commit,
                        openRelated: openRelated,
                        openAgent: { navigator.open(.projectAgent(projectId: itemId)) }
                    )
                }
            }
        }
    }

    /// In the peek and in a panel the labels stand closer to the values.
    var isNarrow: Bool { placement == .peek || placement == .panel }

    var isProject: Bool { (store.state.header?.databaseKey ?? databaseKey) == DatabaseKey.projects }

    var isFile: Bool { (store.state.header?.databaseKey ?? databaseKey) == DatabaseKey.files }

    @ViewBuilder var headerActions: some View {
        if isProject, let pinned = field("pinned") {
            let isPinned = pinned.content == .flag(true)
            Button { commit(.setFlag(propertyKey: pinned.propertyKey, isOn: !isPinned)) } label: {
                Image(systemName: isPinned ? "pin.fill" : "pin")
                    .foregroundStyle(isPinned ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.secondary))
            }
            .macHelp(Text(isPinned ? "project.unpin" : "project.pin", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.projectPin)
        }
    }

    @ViewBuilder var menu: some View {
        if isProject {
            Button { navigator.create(.project(parentId: itemId)) } label: {
                Label { Text("project.newSubproject", bundle: .module) } icon: {
                    Image(systemName: "folder.badge.plus")
                }
            }
            Button { navigator.create(.task(projectId: itemId)) } label: {
                Label { Text("project.newTask", bundle: .module) } icon: { Image(systemName: "checkmark.circle") }
            }
            Divider()
            Button { navigator.open(.projectMailSignals(projectId: itemId)) } label: {
                Label { Text("project.settings.mailSignals", bundle: .module) } icon: {
                    Image(systemName: "envelope.badge")
                }
            }
            Button { navigator.open(.projectAgent(projectId: itemId)) } label: {
                Label { Text("project.agent", bundle: .module) } icon: { Image(systemName: "sparkles") }
            }
            Divider()
        }
        Button(role: .destructive) { store.send(.deletion(.request)) } label: {
            Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
        .disabled(store.state.phase != .content)
    }
}

// MARK: - Details
extension MacItemPage {

    /// The details that a task and an event have instead of an item page. A link in a note names an item without its
    /// database, so only the item itself tells that it is one.
    static func details(itemId: String, databaseKey: String?) -> MacDestination? {
        switch databaseKey {
        case DatabaseKey.tasks: .item(kind: .task, id: itemId)
        case DatabaseKey.events: .item(kind: .event, id: itemId)
        default: nil
        }
    }
}

// MARK: - Page
private extension MacItemPage {

    var title: String? { store.state.header?.title ?? CollectionTitleHints.itemTitle(id: itemId) }

    var icon: MacPageIcon? {
        guard let header = store.state.header else { return nil }
        return isProject
            ? .project(color: store.state.project?.color)
            : MacPageIcon(symbol: MacSymbols.database(header.databaseKey), hex: header.color)
    }

    /// The collection the item is in and, for a project, the project above it.
    var breadcrumb: [MacCrumb] {
        guard let header = store.state.header else { return [] }
        var crumbs = [MacCrumb(
            header.databaseName,
            destination: .collection(.whole(databaseKey: header.databaseKey, databaseId: header.databaseId))
        )]
        if let parent = store.state.project?.parent {
            crumbs.append(MacCrumb(parent.title, destination: .project(id: parent.id)))
        }
        return crumbs
    }

    var isMissing: Bool { store.state.phase == .error && store.state.failure == .notFound }

    var subject: SempTarget? {
        store.state.header.map { header in
            .item(id: itemId, title: header.title, databaseKey: header.databaseKey, meta: header.databaseName)
        }
    }

    var commands: [MacCommand] {
        guard store.state.phase == .content else { return [] }
        return [
            MacCommand(
                "item.delete",
                title: String(localized: "collection.delete", bundle: .module),
                symbol: "trash",
                menu: .file,
                shortcut: MacShortcut(MacShortcut.delete)
            ) {
                // In a text the keys mean "delete to the start of the line".
                if !MacTextFocus.deleteLine() { store.send(.deletion(.request)) }
            }
        ]
    }

    func field(_ key: String) -> FieldView? { store.state.fields.first { $0.propertyKey == key } }
}

// MARK: - Actions
private extension MacItemPage {

    func commit(_ edit: ItemAction.Edit) { edits.save(edit, in: store) }

    func rememberColors(_ project: ProjectView?) {
        guard let project else { return }
        var colors: [String: String?] = [:]
        for line in project.subprojects.map(\.project) + [project.parent].compactMap({ $0 }) {
            colors.updateValue(line.color, forKey: line.id)
        }
        colors.updateValue(project.color, forKey: itemId)
        MacProjectColors.shared.remember(colors)
    }

    func openRelated(_ collection: RelatedView) {
        requested = MacDisposition.requested
        store.send(.navigate(.openRelated(databaseId: collection.databaseId)))
    }

    func route(_ effect: ItemEffect) {
        switch effect {
        case .openItem(let id, let databaseKey): navigator.follow(.item(id: id, databaseKey: databaseKey))
        case .openCollection(let databaseId, let databaseKey, let filterJson, let relationKey):
            let related = RelatedTarget(
                itemId: itemId,
                isProject: isProject,
                includesSubprojects: store.state.project?.includeSubprojects ?? true
            )
            let destination = related.destination(
                databaseId: databaseId,
                databaseKey: databaseKey,
                filterJson: filterJson,
                relationKey: relationKey
            )
            if let destination { navigator.open(destination, requested ?? .current) }
            requested = nil
        case .close: navigator.leave()
        }
    }
}

/// Where a collection connected to an item opens. The tasks and the mail of a project are pages of their own areas; a
/// project's other collections hold its subprojects' items too unless the person chose "Only this project".
struct RelatedTarget: Equatable {

    // MARK: - Properties
    let itemId: String
    let isProject: Bool
    let includesSubprojects: Bool

    // MARK: - Destination
    /// Nil for a collection that has neither a filter nor a relation to the item and so cannot be asked for.
    func destination(databaseId: String, databaseKey: String?, filterJson: String?, relationKey: String?)
        -> MacDestination? {
        switch databaseKey {
        case DatabaseKey.tasks where isProject:
            return .tasks(TasksStart(tab: .all, projectId: itemId, includeSubprojects: includesSubprojects))
        case DatabaseKey.threads where isProject:
            return .mail(MailListStart(projectId: itemId, includeSubprojects: includesSubprojects))
        default: break
        }
        let standsForSubprojects = isProject && includesSubprojects
        if let filterJson {
            return .collection(.matching(
                databaseKey: databaseKey,
                databaseId: databaseId,
                filterJson: filterJson,
                subtreeOf: standsForSubprojects ? itemId : nil
            ))
        }
        guard isProject, let databaseKey, let relationKey else { return nil }
        return .collection(.ofItem(
            databaseKey: databaseKey,
            relationKey: relationKey,
            itemId: itemId,
            includeSubprojects: includesSubprojects
        ))
    }
}

/// The scroll of an item's page, with the margins its place allows.
private struct ItemReadingPage<Content: View>: View {

    let isNarrow: Bool
    @ViewBuilder let content: Content

    var body: some View {
        if isNarrow {
            ScrollView {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 24)
                    .padding(.top, 14)
                    .padding(.bottom, 60)
            }
            .background { MacPaper() }
        } else {
            MacReadingPage { content }
        }
    }
}
