import CoreKit
import XCTest

@testable import CollectionsFeature

/// A router that records every request.
@MainActor
final class RouterSpy: CollectionsRouting {

    struct Page: Equatable {
        let itemId: String
        let trail: [String]
        let focusTitle: Bool
    }

    // MARK: - Properties
    var items: [String] = []
    /// The tenant each of `items` and of `events` was asked for in, in the same order.
    var itemSpaces: [String?] = []
    var eventSpaces: [String?] = []
    var collections: [CollectionTarget] = []
    var pages: [Page] = []
    var events: [String] = []
    var tasks: [String] = []
    var mail: [String] = []
    /// The `includeSubprojects` each of `tasks` and of `mail` was asked with, in the same order.
    var tasksIncludeSubprojects: [Bool] = []
    var mailIncludeSubprojects: [Bool] = []
    var linkedMail: [String] = []
    var linkedMailSpaces: [String?] = []
    var mailSignals: [String] = []
    var agents: [String] = []
    var sharings: [String] = []

    // MARK: - CollectionsRouting
    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {
        items.append("\(itemId):\(databaseKey ?? "-")")
        itemSpaces.append(spaceId)
    }

    func showCollection(_ target: CollectionTarget) { collections.append(target) }
    func showPage(itemId: String, trail: [String], focusTitle: Bool) {
        pages.append(Page(itemId: itemId, trail: trail, focusTitle: focusTitle))
    }

    func showEvent(itemId: String, spaceId: String?) {
        events.append(itemId)
        eventSpaces.append(spaceId)
    }
    func showProjectTasks(projectId: String, includeSubprojects: Bool) {
        tasks.append(projectId)
        tasksIncludeSubprojects.append(includeSubprojects)
    }

    func showProjectMail(projectId: String, includeSubprojects: Bool) {
        mail.append(projectId)
        mailIncludeSubprojects.append(includeSubprojects)
    }

    func showLinkedMail(projectId: String, spaceId: String?) {
        linkedMail.append(projectId)
        linkedMailSpaces.append(spaceId)
    }

    func showProjectMailSignals(projectId: String) { mailSignals.append(projectId) }
    func showProjectAgent(projectId: String) { agents.append(projectId) }
    func showProjectSharing(projectId: String) { sharings.append(projectId) }
}

/// Polls `condition` on the main actor until it holds or `timeout` passes.
@MainActor
func eventually(timeout: Duration = .seconds(5), _ condition: @MainActor () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !condition(), ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(10))
    }
}
