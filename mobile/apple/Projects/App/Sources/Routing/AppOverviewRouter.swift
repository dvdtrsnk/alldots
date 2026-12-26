import CoreKit
import Foundation
import OverviewFeature

/// Routes of the Overview feature, on the stack of `tab`. Screens that later waves build open as a notice that names
/// what was asked for, so that no row is a dead end; the profile opens as a sheet. The router of a shared space's
/// overview opens the tasks, the recordings, the projects and the collections of that space, and nothing else: a space
/// has no Inbox, mail, habits, finance, search or profile, so those routes do nothing there.
@MainActor
final class AppOverviewRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let space: String?

    // MARK: - State
    /// The personal overview whose spaces the router opens; weak, because the screen owns its model.
    private weak var overview: (any OverviewScreenModel)?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab = .overview, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.space = space
    }

    // MARK: - Methods
    /// Reads the spaces to open from `overview`, which shows them as rows.
    func follow(_ overview: any OverviewScreenModel) {
        self.overview = overview
    }
}

// MARK: - Protocol conformance
extension AppOverviewRouter: OverviewRouting {

    func show(_ target: OverviewTarget) {
        if space != nil {
            showInSpace(target)
            return
        }
        switch target {
        case .profile: context.presentSheet(.profile(), from: tab)
        case .inbox: context.showInbox(in: tab)
        case .mail: context.showMail(MailListStart(), in: tab)
        case .recordings: context.push(.recordings(tab: tab), in: tab)
        case .appBlocking: context.push(.appBlockingSettings, in: tab)
        case .habits: context.push(.habits(tab: tab), in: tab)
        case .tasks: context.showTasks(TasksStart(), in: tab)
        case .finance: pending(String(localized: "pending.finance"))
        case .space(let id): showSpace(id)
        case .allProjects:
            context.push(.collection(.whole(databaseKey: "projects", databaseId: nil), tab: tab), in: tab)
        case .project(let id, let spaceId):
            context.push(.collectionItem(itemId: id, databaseKey: "projects", tab: tab, space: spaceId), in: tab)
        case .collection(let ownerModuleId, let databaseId):
            context.push(
                .collection(.whole(databaseKey: nil, databaseId: databaseId, ownerModuleId: ownerModuleId), tab: tab),
                in: tab
            )
        }
    }

    func showSearchResult(_ link: SearchResultLink) {
        guard space == nil else { return }
        let owner = link.spaceId
        switch (link.type, link.itemId) {
        case (.task, let id?): context.showDetails(kind: .task, id: id, from: tab, space: owner)
        case (.event, let id?): context.showDetails(kind: .event, id: id, from: tab, space: owner)
        case (.project, let id?):
            context.push(.collectionItem(itemId: id, databaseKey: "projects", tab: tab, space: owner), in: tab)
        case (.contact, let id?), (.file, let id?):
            context.showItem(itemId: id, databaseKey: link.databaseKey, from: tab, space: owner)
        case (.journal, _) where owner == nil: context.select(.journal)
        case (.mail, _) where owner == nil:
            if let thread = link.threadId {
                context.push(.mailThread(threadId: thread, tab: tab), in: tab)
            } else {
                pending(String(localized: "pending.searchResult"))
            }
        default: pending(String(localized: "pending.searchResult"))
        }
    }
}

// MARK: - Private
private extension AppOverviewRouter {

    func pending(_ title: String) {
        context.push(.pending(title: title), in: tab)
    }

    /// Opens the overview of the space `id`, named as the personal overview's row names it; a space the overview does
    /// not list is not opened.
    func showSpace(_ id: String) {
        guard case .content(let content) = overview?.state,
              let opened = content.spaces.first(where: { $0.id == id })
        else { return }
        context.push(.space(spaceId: id, name: opened.name, tab: tab), in: tab)
    }

    /// The rows of a space's overview: what a space offers opens in that space.
    func showInSpace(_ target: OverviewTarget) {
        switch target {
        case .tasks: context.showTasks(TasksStart(), in: tab, space: space)
        case .allProjects:
            context.push(
                .collection(.whole(databaseKey: "projects", databaseId: nil), tab: tab, space: space),
                in: tab
            )
        case .project(let id, _):
            context.push(.collectionItem(itemId: id, databaseKey: "projects", tab: tab, space: space), in: tab)
        case .collection(let ownerModuleId, let databaseId):
            context.push(
                .collection(
                    .whole(databaseKey: nil, databaseId: databaseId, ownerModuleId: ownerModuleId),
                    tab: tab,
                    space: space
                ),
                in: tab
            )
        case .recordings: context.push(.recordings(tab: tab, space: space), in: tab)
        case .inbox, .mail, .habits, .finance, .appBlocking, .profile, .space: break
        }
    }
}
