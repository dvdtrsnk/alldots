import CoreKit
import Foundation

// MARK: - Message
extension ProjectSharingBlock {

    /// The localized reason why the project cannot be shared, case by case, so that a new one fails the build here.
    func message(bundle: Bundle = .module) -> String {
        switch self {
        case .transferRunning: String(localized: "sharing.blocked.transferRunning", bundle: bundle)
        case .systemProject: String(localized: "sharing.blocked.systemProject", bundle: bundle)
        case .partOfShared: String(localized: "sharing.blocked.partOfShared", bundle: bundle)
        case .accountInactive: String(localized: "sharing.blocked.accountInactive", bundle: bundle)
        }
    }
}
