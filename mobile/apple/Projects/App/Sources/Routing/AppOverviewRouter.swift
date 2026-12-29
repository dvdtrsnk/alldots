import CoreKit
import Foundation
import OverviewFeature

/// Routes of the Overview feature, on the stack of `tab`. Screens that later waves build open as a notice that names
/// what was asked for, so that no row is a dead end; the profile opens as a sheet.
@MainActor
final class AppOverviewRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab = .overview) {
        self.context = context
        self.tab = tab
    }
}

// MARK: - Protocol conformance
extension AppOverviewRouter: OverviewRouting {

    func show(_ target: OverviewTarget) {
        switch target {
        case .profile: context.presentSheet(.profile(), from: tab)
        case .inbox: context.showInbox(in: tab)
        case .mail: context.showMail(MailListStart(), in: tab)
        case .recordings: context.push(.recordings(tab: tab), in: tab)
        case .appBlocking: context.push(.appBlockingSettings, in: tab)
        case .habits: context.push(.habits(tab: tab), in: tab)
        case .tasks: context.showTasks(TasksStart(), in: tab)
        case .finance: pending(String(localized: "pending.finance"))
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
        case (.mail, let itemId):
            if let owner, let thread = link.threadId ?? itemId {
                context.push(.projectMailThread(threadId: thread, tab: tab, space: owner), in: tab)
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
}
