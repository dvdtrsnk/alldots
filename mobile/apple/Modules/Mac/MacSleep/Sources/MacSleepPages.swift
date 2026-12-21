import CoreKit
import MacKit
import SwiftUI

/// The Sleep area: the sleep plan and its nights.
public enum MacSleepPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .sleep:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacSleepIdentifiers.page))
        default: nil
        }
    }
}
