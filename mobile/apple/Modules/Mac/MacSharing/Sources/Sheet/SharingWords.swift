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
