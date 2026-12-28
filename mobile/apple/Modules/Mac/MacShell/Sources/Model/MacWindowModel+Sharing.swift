import CoreKit
import Foundation
import MacKit

/// The project whose sharing sheet is over a window.
struct MacShownSharing: Identifiable {

    /// The project id.
    let id: String
}

// MARK: - Sharing
extension MacWindowModel {

    /// Opens the sharing sheet of `projectId` over the window, after a draft in the quick create panel was asked about.
    public func showSharing(projectId: String) {
        leaveCreate { [weak self] in
            guard let self else { return }
            isSearching = false
            movingProjectId = nil
            sharing = MacShownSharing(id: projectId)
        }
    }

    /// Opens the page of the project `id` of the shared space `spaceId` in the active tab, after a draft in the quick
    /// create panel was asked about.
    public func openSharedProject(id: String, spaceId: String, name: String?) {
        if let name { CollectionTitleHints.rememberItem(id: id, title: name) }
        shell?.remember(sharedProject: id, in: spaceId)
        leaveCreate { [weak self] in
            guard let self else { return }
            isSearching = false
            movingProjectId = nil
            sharing = nil
            open(.project(id: id, spaceId: spaceId))
        }
    }
}
