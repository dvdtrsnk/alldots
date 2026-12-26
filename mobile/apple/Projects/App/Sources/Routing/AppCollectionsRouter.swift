import CollectionsFeature
import CoreKit

/// Routes of the Collections feature, on the stack of the tab it was created for. An item opens the way
/// `NavigationContext.showItem` says for its database. The router of an item shown in a sheet (`closesSheet`) first
/// dismisses that sheet, so that what the item opens appears on the stack under it. A router made for a shared
/// space opens everything in that space, except an item or an event, which opens in the tenant the caller names,
/// and has no route to what a space does not have: mail and mail signals of its own. The person's own mail linked
/// to a project of the space opens in the personal thread list.
@MainActor
final class AppCollectionsRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let closesSheet: Bool
    private let space: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab, closesSheet: Bool = false, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.closesSheet = closesSheet
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppCollectionsRouter: CollectionsRouting {

    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {
        leaveSheet()
        context.showItem(itemId: itemId, databaseKey: databaseKey, from: tab, space: spaceId)
    }

    func showCollection(_ target: CollectionTarget) {
        leaveSheet()
        context.push(.collection(target, tab: tab, space: space), in: tab)
    }

    func showPage(itemId: String, trail: [String], focusTitle: Bool) {
        leaveSheet()
        context.push(.notes(itemId: itemId, tab: tab, trail: trail, focusTitle: focusTitle, space: space), in: tab)
    }

    func showEvent(itemId: String, spaceId: String?) {
        leaveSheet()
        context.showItem(itemId: itemId, databaseKey: "events", from: tab, space: spaceId)
    }

    func showProjectMail(projectId: String, includeSubprojects: Bool) {
        guard space == nil else { return }
        leaveSheet()
        context.showMail(MailListStart(projectId: projectId, includeSubprojects: includeSubprojects), in: tab)
    }

    func showLinkedMail(projectId: String) {
        guard let space else { return }
        leaveSheet()
        let project = MailSpaceProjectRef(spaceId: space, projectId: projectId)
        context.showMail(MailListStart(spaceProject: project), in: tab)
    }

    func showProjectMailSignals(projectId: String) {
        guard space == nil else { return }
        leaveSheet()
        context.push(.projectMailSignals(projectId: projectId, tab: tab), in: tab)
    }

    func showProjectTasks(projectId: String, includeSubprojects: Bool) {
        leaveSheet()
        context.showTasks(
            TasksStart(tab: .all, projectId: projectId, includeSubprojects: includeSubprojects),
            in: tab,
            space: space
        )
    }

    func showProjectAgent(projectId: String) {
        leaveSheet()
        context.push(.sempProjectAgent(projectId: projectId, tab: tab, space: space), in: tab)
    }

    func showProjectSharing(projectId: String) {
        leaveSheet()
        context.presentSheet(.projectSharing(projectId: projectId, tab: tab), from: tab)
    }
}

// MARK: - Private
private extension AppCollectionsRouter {

    func leaveSheet() {
        if closesSheet { context.dismissSheets(in: tab) }
    }
}
