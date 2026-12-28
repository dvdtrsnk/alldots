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
    private let spaceId: String?
    @StateObject private var store: ItemStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - State
    /// Where the modifier keys of the last click asked a related collection to open; its filter comes as an effect.
    @State private var requested: MacDisposition?
    @Environment(\.macPageContext)
    private var context
    private let sharedDeletion: MacSharedProjectDeletion

    // MARK: - Init
    /// - Parameters:
    ///   - models: The models of the tenant of the page.
    ///   - sharing: The models that tell how a project is shared.
    init(
        itemId: String, databaseKey: String?, spaceId: String?, models: any ContentScreenModelFactory,
        sharing: any ScreenModelFactory
    ) {
        self.itemId = itemId
        self.databaseKey = databaseKey
        self.spaceId = spaceId
        sharedDeletion = MacSharedProjectDeletion(models: sharing)
        _store = StateObject(wrappedValue: ItemStore(models.makeItem(itemId: itemId, databaseKey: databaseKey)))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(title: title, icon: icon, breadcrumb: breadcrumb, actions: { headerActions }, menu: { menu })
            .macCommands(commands)
            .macSempSubject(subject)
            .itemAlerts(store)
            .recordTakeOutAlert(store)
            .filePreview(store, isInline: isFile)
            .observing(store) { route($0) }
            .refreshesInBackground { if isActive { store.send(.refresh) } }
            .onChange(of: isActive) { _, isActive in if isActive { store.send(.refresh) } }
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
        case .error where spaceId != nil && state.failure == .notFound:
            ItemGoneView { navigator.open(.allProjects) }
        case .error: MacStatusView(.failure(state.failure) { store.write(.retry) })
        case .content:
            if let details = Self.details(itemId: itemId, databaseKey: state.header?.databaseKey, spaceId: spaceId) {
                MacEmbeddedPage(details)
            } else if let header = state.header?.locked(state.sharedRecord != nil) {
                ItemReadingPage(isNarrow: isNarrow) {
                    ItemPageContent(
                        state: state,
                        header: header,
                        spaceId: spaceId,
                        store: store,
                        isNarrow: isNarrow,
                        commit: commit,
                        openRelated: openRelated,
                        openAgent: { navigator.open(.projectAgent(projectId: itemId, spaceId: spaceId)) },
                        openReturned: openReturned
                    )
                }
            }
        }
    }

    /// In the peek and in a panel the labels stand closer to the values.
    var isNarrow: Bool { placement == .peek || placement == .panel }

    var isProject: Bool { (store.state.header?.databaseKey ?? databaseKey) == DatabaseKey.projects }

    var isFile: Bool { (store.state.header?.databaseKey ?? databaseKey) == DatabaseKey.files }

    var isReadOnly: Bool { store.state.header?.readOnly == true || store.state.sharedRecord != nil }

    /// One who can only read a shared project can leave it from its root, and delete nothing else.
    var canDelete: Bool { !isReadOnly || store.state.header?.isShared == true }

    @ViewBuilder var headerActions: some View {
        if isProject, let pinned = field("pinned") {
            let isPinned = pinned.content == .flag(true)
            Button { commit(.setFlag(propertyKey: pinned.propertyKey, isOn: !isPinned)) } label: {
                Image(systemName: isPinned ? "pin.fill" : "pin")
                    .foregroundStyle(isPinned ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.foreground))
            }
            .macHelp(Text(isPinned ? "project.unpin" : "project.pin", bundle: .module))
            .accessibilityIdentifier(MacCollectionsIdentifiers.projectPin)
        }
    }

    @ViewBuilder var menu: some View {
        if isProject {
            ProjectMenu(projectId: itemId, spaceId: spaceId, isReadOnly: isReadOnly, navigator: navigator)
        }
        if store.state.sharedRecord?.canRemove == true {
            ForEach(recordProjects, id: \.id) { project in
                Button(role: .destructive) {
                    store.write(.edit(.removeTarget(propertyKey: DatabaseKey.projects, targetId: project.id)))
                } label: {
                    Label { Text("record.takeOut", bundle: .module) } icon: { Image(systemName: "folder.badge.minus") }
                }
                .accessibilityIdentifier(MacCollectionsIdentifiers.recordTakeOutPrefix + project.id)
            }
        }
        if canDelete {
            Button(role: .destructive) { delete() } label: {
                Label { Text("collection.delete", bundle: .module) } icon: { Image(systemName: "trash") }
            }
            .disabled(store.state.phase != .content)
        }
    }
}

// MARK: - Shared record
private extension MacItemPage {

    /// The projects the shared record of the page is shown in.
    var recordProjects: [FieldTarget] {
        guard case .targets(let targets) = field(DatabaseKey.projects)?.content else { return [] }
        return targets
    }
}

// MARK: - Details
extension MacItemPage {

    /// The details that a task and an event have instead of an item page. A link in a note names an item without its
    /// database, so only the item itself tells that it is one.
    static func details(itemId: String, databaseKey: String?, spaceId: String?) -> MacDestination? {
        switch databaseKey {
        case DatabaseKey.tasks: .item(kind: .task, id: itemId, spaceId: spaceId)
        case DatabaseKey.events: .item(kind: .event, id: itemId, spaceId: spaceId)
        default: nil
        }
    }
}

// MARK: - Breadcrumb
extension MacItemPage {

    /// The collection the item is in and, for a project, the project above it. Projects, events and files of a shared
    /// project are in the person's merged lists; another database of a shared project has its own.
    static func breadcrumb(_ header: ItemHeader, parent: ProjectLine?, spaceId: String?) -> [MacCrumb] {
        let isMerged = [DatabaseKey.projects, DatabaseKey.events, DatabaseKey.files]
            .contains { $0 == header.databaseKey }
        let collection: MacDestination = if spaceId == nil {
            .collection(.whole(databaseKey: header.databaseKey, databaseId: header.databaseId))
        } else if isMerged {
            .collection(.whole(databaseKey: header.databaseKey, databaseId: nil))
        } else {
            .collection(.whole(databaseKey: header.databaseKey, databaseId: header.databaseId), spaceId: spaceId)
        }
        var crumbs = [MacCrumb(header.databaseName, destination: collection)]
        if let parent {
            crumbs.append(MacCrumb(parent.title, destination: .project(id: parent.id, spaceId: parent.spaceId)))
        }
        return crumbs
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

    var breadcrumb: [MacCrumb] {
        guard let header = store.state.header else { return [] }
        return Self.breadcrumb(header, parent: store.state.project?.parent, spaceId: spaceId)
    }

    var subject: SempTarget? {
        store.state.header.map { header in
            .item(
                id: itemId, title: header.title, databaseKey: header.databaseKey, meta: header.databaseName,
                spaceId: spaceId
            )
        }
    }

    var commands: [MacCommand] {
        guard store.state.phase == .content, canDelete else { return [] }
        return [
            MacCommand(
                "item.delete",
                title: String(localized: "collection.delete", bundle: .module),
                symbol: "trash",
                menu: .file,
                shortcut: MacShortcut(MacShortcut.delete)
            ) {
                // In a text the keys mean "delete to the start of the line".
                if !MacTextFocus.deleteLine() { delete() }
            }
        ]
    }

    func field(_ key: String) -> FieldView? { store.state.fields.first { $0.propertyKey == key } }
}

// MARK: - Actions
private extension MacItemPage {

    func commit(_ edit: ItemAction.Edit) { store.write(.edit(edit)) }

    /// Deletes the item: a shared project ends for the others first, everything else is asked about as ever.
    func delete() {
        guard isProject else { return store.send(.deletion(.request)) }
        // A page outside a shell is never told that it left.
        let page = context ?? MacPageContext(
            destination: .item(id: itemId, databaseKey: databaseKey, spaceId: spaceId), placement: .tab
        )
        page.deleteProject(
            itemId, title: title ?? "", with: sharedDeletion,
            share: { [navigator, itemId] in navigator.showSharing(projectId: itemId) },
            ordinary: { [store] in store.send(.deletion(.request)) },
            gone: { [navigator] in navigator.leave() }
        )
    }

    func rememberColors(_ project: ProjectView?) {
        guard let project else { return }
        var colors: [String: String?] = [:]
        for line in project.subprojects.map(\.project) + [project.parent].compactMap({ $0 }) {
            colors.updateValue(line.color, forKey: line.id)
        }
        colors.updateValue(project.color, forKey: itemId)
        MacProjectColors.shared.remember(colors)
    }

    func openReturned(_ page: ReturnedPage) {
        requested = MacDisposition.requested
        store.send(.navigate(.openReturnedPage(id: page.id)))
    }

    func openRelated(_ collection: RelatedView) {
        requested = MacDisposition.requested
        let projectId = collection.projectMail?.projectId
        store.send(.navigate(.openRelated(databaseId: collection.databaseId, projectId: projectId)))
    }

    func route(_ effect: ItemEffect) {
        switch effect {
        // The shared layer names the tenant, also of a personal item linked to a shared project.
        case .openItem(let id, let databaseKey, let named):
            navigator.follow(.item(id: id, databaseKey: databaseKey, spaceId: named))
        case .openCollection(let databaseId, let databaseKey, let filterJson, let relationKey):
            let related = RelatedTarget(
                itemId: itemId,
                isProject: isProject,
                includesSubprojects: store.state.project?.includeSubprojects ?? true,
                spaceId: spaceId
            )
            let destination = related.destination(
                databaseId: databaseId,
                databaseKey: databaseKey,
                filterJson: filterJson,
                relationKey: relationKey
            )
            if let destination { navigator.open(destination, requested ?? .current) }
            requested = nil
        case .openProjectMail(let projectId, let spaceId):
            navigator.open(.projectMail(projectId: projectId, spaceId: spaceId), requested ?? .current)
            requested = nil
        case .openPage(let pageId, _):
            navigator.open(.note(itemId: pageId, spaceId: spaceId), requested ?? .current)
            requested = nil
        case .close: navigator.leave()
        }
    }
}

/// What the "…" menu of a project's page offers beside its deletion.
struct ProjectMenu: View {

    // MARK: - Dependencies
    let projectId: String
    let spaceId: String?
    let isReadOnly: Bool
    let navigator: MacNavigator

    // MARK: - Body
    var body: some View {
        Button { navigator.showSharing(projectId: projectId) } label: {
            Label { Text("project.share", bundle: .module) } icon: { Image(systemName: "person.2") }
        }
        .accessibilityIdentifier(MacCollectionsIdentifiers.projectShare)
        Divider()
        if !isReadOnly {
            Button { navigator.create(.project(parentId: projectId, spaceId: spaceId)) } label: {
                Label { Text("project.newSubproject", bundle: .module) } icon: {
                    Image(systemName: "folder.badge.plus")
                }
            }
            Button { navigator.create(.task(projectId: projectId)) } label: {
                Label { Text("project.newTask", bundle: .module) } icon: { Image(systemName: "checkmark.circle") }
            }
            Divider()
        }
        // New mail is never assigned to a shared project.
        if spaceId == nil {
            Button { navigator.open(.projectMailSignals(projectId: projectId)) } label: {
                Label { Text("project.settings.mailSignals", bundle: .module) } icon: {
                    Image(systemName: "envelope.badge")
                }
            }
        }
        Button { navigator.open(.projectAgent(projectId: projectId, spaceId: spaceId)) } label: {
            Label { Text("project.agent", bundle: .module) } icon: { Image(systemName: "sparkles") }
        }
        Divider()
    }
}

/// An item or a list of a shared project that is not there, with the way to all projects.
struct ItemGoneView: View {

    let openProjects: @MainActor () -> Void

    var body: some View {
        MacStatusView(.empty(
            title: Text("item.gone.title", bundle: .module),
            message: Text("item.gone.message", bundle: .module),
            symbol: "person.2.slash",
            action: .init(Text("item.gone.projects", bundle: .module), run: openProjects)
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
            .macEdgeOnceScrolled()
            .background { MacPaper() }
        } else {
            MacReadingPage { content }
        }
    }
}

// MARK: - Preview
#Preview("Shared project, owner") { sharedProjectPreview(readOnly: false) }

#Preview("Shared project, read only") { sharedProjectPreview(readOnly: true) }

@MainActor
private func sharedProjectPreview(readOnly: Bool) -> some View {
    let state = ItemState(
        phase: .content,
        header: ItemHeader(
            itemId: "p", databaseId: "db", databaseKey: "projects", databaseName: "Projects", icon: nil,
            color: nil, title: "Cottage", readOnly: readOnly, isShared: true
        ),
        project: ProjectView(parent: nil, subprojects: [], includeSubprojects: true, closeOffer: nil, closing: false),
        personalLinks: [PersonalLinkGroup(
            databaseId: "j", databaseKey: "journal", databaseName: nil, count: 1,
            items: [PersonalLinkItem(id: "d", title: "Monday")]
        )]
    )
    let models = ScriptedScreenModelFactory()
    models.item = { _, _ in ScriptedItemScreenModel(state: state) }
    return MacItemPage(itemId: "p", databaseKey: "projects", spaceId: "s", models: models, sharing: models)
        .frame(width: 800, height: 700)
}
