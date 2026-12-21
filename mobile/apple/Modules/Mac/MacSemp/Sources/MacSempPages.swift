import CoreKit
import MacKit
import SwiftUI

/// The Semp area: Semp's places, as a page and in the panel at the side of the window, and the agent of a project.
public enum MacSempPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .semp, .projectAgent:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacSempIdentifiers.page))
        default: nil
        }
    }
}
