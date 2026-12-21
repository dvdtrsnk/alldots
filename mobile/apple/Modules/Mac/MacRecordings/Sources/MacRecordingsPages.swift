import CoreKit
import MacKit
import SwiftUI

/// The Recordings area: the recordings, a transcript, the page of an event and the recorder.
public enum MacRecordingsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .recordings, .transcript, .meeting:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacRecordingsIdentifiers.page))
        default: nil
        }
    }
}
