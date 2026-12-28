import CoreKit
import Foundation

/// Navigation the Collections feature requests. The app implements it on its own navigation stacks.
///
/// The screens of the other features that a collection or an item reaches (the tasks, the mail, the mail signals,
/// the agent and the subpages of a project, the sheet of an event) are not built here: the app maps these requests
/// to them.
@MainActor
public protocol CollectionsRouting: AnyObject {

    // MARK: - Collections and items
    /// Opens the detail of an item of any database, except an event, which has its own sheet. `spaceId` is the shared
    /// project the item is in, `nil` for one of the person's own, whatever the screen that asks shows.
    func showItem(itemId: String, databaseKey: String?, spaceId: String?)
    /// Opens a collection, such as the files of a project or a related collection of an item.
    func showCollection(_ target: CollectionTarget)

    // MARK: - Screens of other features
    /// The subpage `itemId` linked from the notes of a project, under the pages of `trail`, outermost first;
    /// `focusTitle` puts the cursor into its title.
    func showPage(itemId: String, trail: [String], focusTitle: Bool)
    /// The shared "Podrobnosti" sheet of an event of the shared project `spaceId`, `nil` for the person's own.
    func showEvent(itemId: String, spaceId: String?)
    /// The tasks of a project; with `includeSubprojects` those of the projects below it too.
    func showProjectTasks(projectId: String, includeSubprojects: Bool)
    /// The mail of a project; with `includeSubprojects` that of the projects below it too.
    func showProjectMail(projectId: String, includeSubprojects: Bool)
    /// The mail of the shared project `projectId` of the space `spaceId`, or of the space whose screens this router
    /// serves when it is nil.
    func showLinkedMail(projectId: String, spaceId: String?)
    /// Which people, domains and keywords mark the project's mail, with the threads they match.
    func showProjectMailSignals(projectId: String)
    func showProjectAgent(projectId: String)
    /// The sheet of the project's sharing.
    func showProjectSharing(projectId: String)
}

// MARK: - Preview router
@MainActor
final class PreviewCollectionsRouter: CollectionsRouting {

    // MARK: - Methods
    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {}
    func showCollection(_ target: CollectionTarget) {}
    func showPage(itemId: String, trail: [String], focusTitle: Bool) {}
    func showEvent(itemId: String, spaceId: String?) {}
    func showProjectTasks(projectId: String, includeSubprojects: Bool) {}
    func showProjectMail(projectId: String, includeSubprojects: Bool) {}
    func showLinkedMail(projectId: String, spaceId: String?) {}
    func showProjectMailSignals(projectId: String) {}
    func showProjectAgent(projectId: String) {}
    func showProjectSharing(projectId: String) {}
}
