import CoreKit
import MacKit
import SwiftUI

/// The Collections area: collections of any database, item pages and projects.
public enum MacCollectionsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .collection(let target):
            AnyView(MacCollectionPage(target: target, models: models))
        case .collectionItem(let id, let databaseKey):
            AnyView(MacItemPage(itemId: id, databaseKey: databaseKey, models: models))
        default: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .project(let parentId) = what else { return nil }
        return AnyView(NewProjectPanel(parentId: parentId, models: models))
    }
}
