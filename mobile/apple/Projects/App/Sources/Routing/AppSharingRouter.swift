import CoreKit
import SharingFeature

/// Routes of the Sharing feature: an accepted project opens on the Overview, and the sheet of a project the person left
/// or deleted closes the project on the tab it was opened from.
@MainActor
final class AppSharingRouter {

    // MARK: - Dependencies
    /// Weak, so that the wait for an abandoned deletion, which holds the router, does not hold the window.
    private weak var context: NavigationContext?
    private let tab: AppTab
    /// The project of the sheet; nil for a router of no sheet, which leaves no project.
    private let projectId: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab = .overview, projectId: String? = nil) {
        self.context = context
        self.tab = tab
        self.projectId = projectId
    }
}

// MARK: - Protocol conformance
extension AppSharingRouter: SharingRouting {

    func openProject(projectId: String, spaceId: String, name: String) {
        context?.showSharedProject(projectId: projectId, spaceId: spaceId, name: name)
    }

    func openEvent(itemId: String, spaceId: String?) {
        context?.dismissSheets(in: tab)
        context?.showItem(itemId: itemId, databaseKey: "events", from: tab, space: spaceId)
    }

    func keepDraft(_ draft: SharingDraft) {
        if let projectId { context?.sharingDrafts[projectId] = draft }
    }

    func takeDraft() -> SharingDraft? {
        projectId.flatMap { context?.sharingDrafts.removeValue(forKey: $0) }
    }

    func closeProject() {
        context?.closeProject(in: tab)
    }

    func closeAbandonedProject() {
        if let projectId { context?.closeProject(projectId, ifInFrontOf: tab) }
    }

    func awaitAbandonedDeletion(_ wait: @escaping @MainActor () async -> Void) {
        context?.awaitAbandonedDeletion(wait)
    }
}
