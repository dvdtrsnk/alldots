import CoreKit
import Foundation

// MARK: - SpaceRole
extension SpaceRole {

    var sharingTitle: String {
        switch self {
        case .owner: String(localized: "sharing.role.owner", bundle: .module)
        case .editor: String(localized: "sharing.role.editor", bundle: .module)
        case .viewer: String(localized: "sharing.role.viewer", bundle: .module)
        }
    }
}

// MARK: - ProjectSharingBlock
extension ProjectSharingBlock {

    var macMessage: String {
        switch self {
        case .transferRunning: String(localized: "sharing.blocked.transferRunning", bundle: .module)
        case .systemProject: String(localized: "sharing.blocked.systemProject", bundle: .module)
        case .partOfShared: String(localized: "sharing.blocked.partOfShared", bundle: .module)
        case .accountInactive: String(localized: "sharing.blocked.accountInactive", bundle: .module)
        case .eventsNotSaved: String(localized: "sharing.blocked.eventsNotSaved", bundle: .module)
        case .calendarSignIn: String(localized: "sharing.blocked.calendarSignIn", bundle: .module)
        }
    }
}
