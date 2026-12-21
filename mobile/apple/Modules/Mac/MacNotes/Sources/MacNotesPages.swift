import CoreKit
import MacKit
import SwiftUI

/// The Notes area: the page of notes of an item. Its editor is also what other areas embed.
public enum MacNotesPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .note:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacNotesIdentifiers.page))
        default: nil
        }
    }
}
