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

    /// Opens a project of another tenant than the person's own. It shows the sharing sheet, which finds the tenant by
    /// the project id, so `spaceId` is not needed; a page would ask the person's own tenant and stay in the history of
    /// the tab.
    public func openSharedProject(id: String, spaceId: String, name: String?) {
        if let name { CollectionTitleHints.rememberItem(id: id, title: name) }
        showSharing(projectId: id)
    }
}
