import CoreKit
import MacKit
import SwiftUI

/// The Settings area in the windows of the app: the Trash. The pages of the settings are in their own window
/// (`MacSettingsView`).
public enum MacSettingsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .trash: AnyView(TrashPage(models: models))
        default: nil
        }
    }
}
