import CoreKit
import MacKit
import SwiftUI

/// The Habits area.
public enum MacHabitsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .habits:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacHabitsIdentifiers.page))
        default: nil
        }
    }
}
