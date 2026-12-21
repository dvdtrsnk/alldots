import CoreKit
import MacKit
import SwiftUI

/// The Collections area: collections of any database, item pages and projects.
public enum MacCollectionsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .collection, .collectionItem:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacCollectionsIdentifiers.page))
        default: nil
        }
    }
}
