import CoreKit
import Foundation

// MARK: - Lock reasons
extension EventLock {

    /// The line that says why an event's time and guests are fixed.
    var text: String {
        switch self {
        case .organizedByOthers: String(localized: "details.lock.organizedByOthers", bundle: .module)
        case .readOnlyCalendar: String(localized: "details.lock.readOnlyCalendar", bundle: .module)
        case .guestsInvited: String(localized: "details.lock.guestsInvited", bundle: .module)
        }
    }
}
