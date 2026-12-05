import CoreKit
import SwiftUI

/// The way the page moves when the kind of the shown period changes, as the turn of a page moves it sideways: to a
/// longer period (a day to a month or a year, a month to a year) the new page comes down from above, as the axis has
/// the longer periods above the shorter ones, and the page in view leaves downwards; to a shorter one the other way
/// round. The two pages move as one, by the height of the screen.
enum JournalLevelChange: Equatable {

    case longer
    case shorter

    /// The change from a period of kind `old` to one of kind `new`; `nil` when the kind stays.
    init?(from old: JournalPeriodKind, to new: JournalPeriodKind) {
        guard old != new else { return nil }
        self = new.level > old.level ? .longer : .shorter
    }

    /// The pages' transition, moving them `distance` up or down.
    func transition(distance: CGFloat) -> AnyTransition {
        let comes: CGFloat = self == .longer ? -distance : distance
        return .asymmetric(insertion: .offset(y: comes), removal: .offset(y: -comes))
    }

    /// The pages move as the turn of a page does.
    static var animation: Animation { .interpolatingSpring(duration: 0.35, bounce: 0) }
}

// MARK: - Levels
extension JournalPeriodKind {

    /// How long the period is, from a day (0) to a year (4).
    var level: Int {
        switch self {
        case .day: 0
        case .week: 1
        case .month: 2
        case .quarter: 3
        case .year: 4
        }
    }
}
