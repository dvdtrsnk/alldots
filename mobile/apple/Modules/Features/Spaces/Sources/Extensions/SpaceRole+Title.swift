import CoreKit
import Foundation

// MARK: - Title
extension SpaceRole {

    /// The localized name of the role, case by case, so that a new role fails the build here.
    var title: String {
        switch self {
        case .owner: String(localized: "spaces.role.owner", bundle: .module)
        case .editor: String(localized: "spaces.role.editor", bundle: .module)
        case .viewer: String(localized: "spaces.role.viewer", bundle: .module)
        }
    }
}
