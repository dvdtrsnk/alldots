import CoreKit
import MacKit
import SwiftUI

/// The Calendar area: the calendar, the invitations and the panel of a new event.
public enum MacCalendarPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .calendar, .invitations:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacCalendarIdentifiers.page))
        default: nil
        }
    }
}
