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

    /// Leaves the project `projectId` when its page is what `tab` shows, in whatever tenant it is read by now. While a
    /// sheet other than the project's sharing is over the page, so that nothing typed there is lost, the leaving waits
    /// until that sheet closes.
    func closeProject(_ projectId: String, ifInFrontOf tab: AppTab) {
        abandonedProjects[tab, default: []].insert(projectId)
        leaveAbandonedProjects()
    }

    func awaitAbandonedDeletion(_ wait: @escaping @MainActor () async -> Void) {
        abandonedDeletions.append(Task { await wait() })
    }

    func endAbandonedDeletions() {
        abandonedDeletions.forEach { $0.cancel() }
        abandonedDeletions = []
    }

    /// Leaves each project whose leaving waits and can happen now. A page that is no longer on top is let be.
    func leaveAbandonedProjects() {
        guard !isBlocked else { return }
        for (tab, projectIds) in abandonedProjects {
            guard let stack = layers(of: tab).first, case .collectionItem(let projectId, _, _, _) = stack.top,
                  projectIds.contains(projectId) else {
                abandonedProjects[tab] = nil
                continue
            }
            if let sheet = stack.presented, sheet != .projectSharing(projectId: projectId, tab: tab) { continue }
            abandonedProjects[tab] = nil
            closeProject(in: tab)
        }
    }

    /// Leaves the project that the person has no more: its sheets close and `tab` shows its root.
    func closeProject(in tab: AppTab) {
        leaveSheets(in: tab)
        stack(for: tab)?.showRoot()
    }
}

// MARK: - Over whatever is shown
extension NavigationContext {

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
