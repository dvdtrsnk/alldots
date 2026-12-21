import CoreKit
import MacKit
import SwiftUI

/// The Settings area: the pages of the Settings window and the Trash.
public enum MacSettingsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .settings, .trash:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacSettingsIdentifiers.page))
        default: nil
        }
    }
}
