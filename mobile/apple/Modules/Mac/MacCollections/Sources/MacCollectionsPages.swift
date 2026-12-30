import CoreKit
import MacKit
import SwiftUI

/// The Collections area: collections of any database, item pages and projects.
public enum MacCollectionsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .collection(let target, let spaceId):
            AnyView(MacCollectionPage(
                target: target, spaceId: spaceId, models: models.content(in: spaceId), sharing: models
            ))
        case .collectionItem(let id, let databaseKey, let spaceId):
            AnyView(MacItemPage(
                itemId: id, databaseKey: databaseKey, spaceId: spaceId, models: models.content(in: spaceId),
                sharing: models
            ))
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .item, .meeting, .note, .mail, .mailThread,
             .mailCompose, .projectMailSignals, .projectMail, .semp, .projectAgent, .aiChanges, .habits, .habit,
             .sleep, .recordings, .transcript,
             .trash, .settings, .pending: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .project(let parentId, let spaceId) = what else { return nil }
        return AnyView(NewProjectPanel(parentId: parentId, spaceId: spaceId, models: models.content(in: spaceId)))
    }
}
