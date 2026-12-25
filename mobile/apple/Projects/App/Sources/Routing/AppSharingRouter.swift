import CoreKit
import SharingFeature

/// Routes of the Sharing feature: an accepted project opens on the Overview, and the sheet of a project the person left
/// or deleted closes the project on the tab it was opened from.
@MainActor
final class AppSharingRouter {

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
extension AppSharingRouter: SharingRouting {

    func openProject(projectId: String, spaceId: String, name: String) {
        context.showSharedProject(projectId: projectId, spaceId: spaceId, name: name)
    }

    func closeProject() {
        context.closeProject(in: tab)
    }
}
