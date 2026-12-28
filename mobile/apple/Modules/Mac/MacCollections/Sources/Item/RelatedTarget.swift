import CoreKit
import MacKit

/// Where a collection connected to an item opens. The tasks and the mail of a project are pages of their own areas; a
/// project's other collections hold its subprojects' items too unless the person chose "Only this project".
struct RelatedTarget: Equatable {

    // MARK: - Properties
    let itemId: String
    let isProject: Bool
    let includesSubprojects: Bool
    /// The tenant of the item's page.
    var spaceId: String? = nil

    // MARK: - Destination
    /// Nil for a collection that has neither a filter nor a relation to the item and so cannot be asked for.
    func destination(databaseId: String, databaseKey: String?, filterJson: String?, relationKey: String?)
        -> MacDestination? {
        switch databaseKey {
        case DatabaseKey.tasks where isProject:
            return .tasks(TasksStart(tab: .all, projectId: itemId, includeSubprojects: includesSubprojects))
        case DatabaseKey.threads where isProject:
            return .mail(MailListStart(projectId: itemId, includeSubprojects: includesSubprojects))
        default: break
        }
        let standsForSubprojects = isProject && includesSubprojects
        if let filterJson {
            return .collection(.matching(
                databaseKey: databaseKey,
                databaseId: databaseId,
                filterJson: filterJson,
                subtreeOf: standsForSubprojects ? itemId : nil,
                relatedTo: itemId
            ), spaceId: spaceId)
        }
        guard isProject, let databaseKey, let relationKey else { return nil }
        return .collection(.ofItem(
            databaseKey: databaseKey,
            relationKey: relationKey,
            itemId: itemId,
            includeSubprojects: includesSubprojects
        ), spaceId: spaceId)
    }
}
