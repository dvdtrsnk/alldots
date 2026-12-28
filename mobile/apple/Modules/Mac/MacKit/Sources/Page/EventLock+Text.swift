import CoreKit
import Foundation

extension EventLock {

    /// The one line that says why the fields the event's calendar holds cannot be changed here.
    public var macText: String {
        switch self {
        case .organizedByOthers: String(localized: "details.lock.organizedByOthers", bundle: .module)
        case .readOnlyCalendar: String(localized: "details.lock.readOnlyCalendar", bundle: .module)
        case .guestsInvited: String(localized: "details.lock.guestsInvited", bundle: .module)
        }
    }
}
