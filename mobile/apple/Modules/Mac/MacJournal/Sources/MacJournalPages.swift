import CoreKit
import MacKit
import SwiftUI

/// The Journal area: the diary with its time axis.
public enum MacJournalPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .journal:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacJournalIdentifiers.page))
        default: nil
        }
    }
}
