import CoreKit

// MARK: - Sharing
extension NavigationContext {

    /// Opens the shared project `projectId` of the space `spaceId` on the Overview tab, over whatever sheet was open.
    /// `name` titles its page before the first read.
    func showSharedProject(projectId: String, spaceId: String, name: String? = nil) {
        guard !isBlocked else { return }
        if let name { CollectionTitleHints.rememberItem(id: projectId, title: name) }
        showOnOverview(
            .collectionItem(itemId: projectId, databaseKey: "projects", tab: .overview, space: spaceId)
        )
    }

    /// Opens the list of all projects on the Overview tab.
    func showProjects() {
        showOnOverview(.collection(.whole(databaseKey: "projects", databaseId: nil), tab: .overview))
    }

    /// Opens the profile sheet, which shows the waiting invitations, over the Overview tab.
    func showProjectInvitations() {
        guard !isBlocked else { return }
        leaveAllSheets()
        whenShown(.overview) { $0.presentSheet(.profile(), from: .overview) }
    }

    /// Leaves the project `projectId` when its page is what `tab` shows in front, in whatever tenant it is read by
    /// now. A sheet other than the project's sharing keeps the page under it, so that nothing typed there is lost.
    func closeProject(_ projectId: String, ifInFrontOf tab: AppTab) {
        guard let stack = stack(for: tab), case .collectionItem(projectId, _, _, _) = stack.top else { return }
        if let sheet = stack.presented, sheet != .projectSharing(projectId: projectId, tab: tab) { return }
        closeProject(in: tab)
    }

    /// Leaves the project that the person has no more: its sheets close and `tab` shows its root.
    func closeProject(in tab: AppTab) {
        leaveSheets(in: tab)
        stack(for: tab)?.showRoot()
    }
}

// MARK: - Private
private extension NavigationContext {

    func showOnOverview(_ destination: AppDestination) {
        guard !isBlocked else { return }
        leaveAllSheets()
        whenShown(.overview) { $0.push(destination, in: .overview) }
    }

    /// NavigatorUI ignores a sheet while another one is presented, so an open sheet would swallow what opens next.
    func leaveAllSheets() {
        for tab in [AppTab.overview, .calendar, .journal] {
            leaveSheets(in: tab)
        }
    }
}
