import CoreKit
import MacKit
import SwiftUI

/// The Sleep area: the sleep plan and one night.
public enum MacSleepPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .sleep(let night?): AnyView(SleepNightPage(night: night, models: models))
        case .sleep: AnyView(SleepPlanPage(models: models))
        default: nil
        }
    }
}
