import CoreKit
import Foundation

// MARK: - Obstacle
extension ProjectTransferObstacle {

    /// The reason to give for an obstacle that events make; nil for a full disk, which names none.
    var block: ProjectSharingBlock? {
        switch self {
        case .eventsNotSaved: .eventsNotSaved
        case .calendarSignIn: .calendarSignIn
        case .storageFull: nil
        }
    }
}

// MARK: - Message
extension ProjectSharingBlock {

    /// The localized reason why the project cannot be shared, or after a failed end why its sharing cannot be ended,
    /// case by case, so that a new one fails the build here.
    func message(after direction: ProjectTransferDirection? = nil, bundle: Bundle = .module) -> String {
        switch self {
        case .transferRunning: String(localized: "sharing.blocked.transferRunning", bundle: bundle)
        case .systemProject: String(localized: "sharing.blocked.systemProject", bundle: bundle)
        case .partOfShared: String(localized: "sharing.blocked.partOfShared", bundle: bundle)
        case .accountInactive: String(localized: "sharing.blocked.accountInactive", bundle: bundle)
        case .eventsNotSaved where direction == .return:
            String(localized: "sharing.blocked.eventsNotSaved.end", bundle: bundle)
        case .eventsNotSaved: String(localized: "sharing.blocked.eventsNotSaved", bundle: bundle)
        case .calendarSignIn: String(localized: "sharing.blocked.calendarSignIn", bundle: bundle)
        }
    }
}
