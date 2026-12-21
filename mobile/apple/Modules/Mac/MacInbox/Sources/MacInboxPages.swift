import CoreKit
import MacKit
import SwiftUI

/// The Inbox area: the Inbox and the panel of a new capture.
public enum MacInboxPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .inbox:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacInboxIdentifiers.page))
        default: nil
        }
    }
}
