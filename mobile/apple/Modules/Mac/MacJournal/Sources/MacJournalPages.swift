import CoreKit
import MacKit
import SwiftUI

/// The Journal area: the diary with its time axis.
public enum MacJournalPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .journal(let ref): AnyView(JournalDiaryPage(ref: ref, models: models))
        default: nil
        }
    }
}
