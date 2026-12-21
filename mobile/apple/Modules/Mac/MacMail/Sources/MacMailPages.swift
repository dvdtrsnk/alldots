import CoreKit
import MacKit
import SwiftUI

/// The Mail area: the mail, one conversation, the editor of a message and the mail signals of a project.
public enum MacMailPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .mail, .mailThread, .mailCompose, .projectMailSignals:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacMailIdentifiers.page))
        default: nil
        }
    }
}
