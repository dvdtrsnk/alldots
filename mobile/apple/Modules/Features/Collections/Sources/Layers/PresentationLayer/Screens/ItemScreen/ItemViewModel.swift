import Combine
import CoreKit
import Foundation

/// Thin adapter between the item screens and their shared screen model: republishes the state, forwards intents and
/// turns effects into routing. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class ItemViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ItemScreenModel
    private let router: any CollectionsRouting
    let itemId: String
    /// Opens the subpages linked from the notes a project shows on its page.
    private(set) lazy var noteRouter = ProjectNoteRouter(router: router) { [weak self] in self?.state.header?.title }

    // MARK: - Published Properties
    @Published private(set) var state: ItemState

    // MARK: - Init
    init(itemId: String, model: any ItemScreenModel, router: any CollectionsRouting) {
        self.itemId = itemId
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: ItemAction) {
        model.send(action)
    }

    /// Whether a write of the item or of its page is on its way, as the shared state says now.
    var isWriting: Bool {
        let current = model.state
        return current.saving || current.page.status == .saving
    }

    /// Takes the model's state as it is now, which a screen that another one covered needs when it is revealed: it is
    /// not observed while covered, so it holds what it had published then, and an item that finished goes back to its
    /// start with `deleted` set, which makes the screen dismiss itself without showing what it held.
    func takeCurrentState() {
        let current = model.state
        if current != state { state = current }
    }

    /// The screens a project's own rows reach: those of other features, and the projects above and below it. The tasks,
    /// the mail and the files hold the subprojects' too unless the person chose "Only this project".
    func showProject(_ destination: ProjectDestination) {
        switch destination {
        case .tasks: router.showProjectTasks(projectId: itemId, includeSubprojects: includesSubprojects)
        case .mail: router.showProjectMail(projectId: itemId, includeSubprojects: includesSubprojects)
        case .linkedMail: router.showLinkedMail(projectId: itemId, spaceId: nil)
        case .mailSignals: router.showProjectMailSignals(projectId: itemId)
        case .agent: router.showProjectAgent(projectId: itemId)
        case .sharing: router.showProjectSharing(projectId: itemId)
        case .files:
            router.showCollection(
                .ofItem(
                    databaseKey: DatabaseKey.files,
                    relationKey: DatabaseKey.projects,
                    itemId: itemId,
                    includeSubprojects: includesSubprojects
                )
            )
        case .project(let line):
            router.showItem(itemId: line.id, databaseKey: DatabaseKey.projects, spaceId: line.spaceId)
        }
    }
}

/// Where a row of a project's screen leads.
enum ProjectDestination: Equatable {

    case tasks, mail, mailSignals, agent, files
    case sharing
    /// The mail of the shared project.
    case linkedMail
    /// The parent of the project, or one of its subprojects.
    case project(ProjectLine)
}

// MARK: - Private
private extension ItemViewModel {

    /// Whether what the project's screen opens counts the subprojects' items: until the person says otherwise.
    var includesSubprojects: Bool { state.project?.includeSubprojects ?? true }

    /// A project's related rows hold its subprojects' items unless the person chose "Only this project", and the list
    /// names the subproject each of them comes from: this is the project the list stands for, `nil` for any other item.
    func subtreeOfProject(isProject: Bool) -> String? {
        guard isProject, includesSubprojects else { return nil }
        return itemId
    }

    func route(_ effect: ItemEffect) {
        switch effect {
        case .openItem(let id, let databaseKey, let spaceId):
            switch databaseKey {
            case DatabaseKey.events: router.showEvent(itemId: id, spaceId: spaceId)
            default: router.showItem(itemId: id, databaseKey: databaseKey, spaceId: spaceId)
            }
        case .openCollection(let databaseId, let databaseKey, let filterJson, let relationKey):
            openCollection(
                databaseId: databaseId,
                databaseKey: databaseKey,
                filterJson: filterJson,
                relationKey: relationKey
            )
        case .openProjectMail(let projectId, let spaceId):
            router.showLinkedMail(projectId: projectId, spaceId: spaceId)
        case .openPage(let pageId, _):
            router.showPage(itemId: pageId, trail: [state.header?.title ?? ""], focusTitle: false)
        case .close:
            break
        }
    }

    /// A related collection opens as a collection of the items it counts; one a project has nothing in has no filter
    /// but the relation that will hold the project. Tasks and mail of a project belong to other features, and a
    /// collection with neither (mail threads) cannot be queried here.
    func openCollection(databaseId: String, databaseKey: String?, filterJson: String?, relationKey: String?) {
        let isProject = state.header?.databaseKey == DatabaseKey.projects
        switch databaseKey {
        case DatabaseKey.tasks where isProject:
            router.showProjectTasks(projectId: itemId, includeSubprojects: includesSubprojects)
        case DatabaseKey.threads where isProject:
            router.showProjectMail(projectId: itemId, includeSubprojects: includesSubprojects)
        default:
            if filterJson == nil, isProject, let databaseKey, let relationKey {
                router.showCollection(
                    .ofItem(
                        databaseKey: databaseKey,
                        relationKey: relationKey,
                        itemId: itemId,
                        includeSubprojects: includesSubprojects
                    )
                )
                return
            }
            guard let filterJson else { return }
            router.showCollection(
                .matching(
                    databaseKey: databaseKey,
                    databaseId: databaseId,
                    filterJson: filterJson,
                    subtreeOf: subtreeOfProject(isProject: isProject)
                )
            )
        }
    }
}
