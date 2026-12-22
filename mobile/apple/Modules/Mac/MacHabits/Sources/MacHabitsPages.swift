import CoreKit
import MacKit
import SwiftUI

/// The Habits area: the list of the habits and the page of one.
public enum MacHabitsPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .habits: AnyView(HabitsPage(models: models))
        case .habit(let seriesId): AnyView(HabitPage(seriesId: seriesId, models: models))
        default: nil
        }
    }
}
