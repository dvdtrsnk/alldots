import CoreKit
import Foundation

// MARK: - Title
extension SpaceRole {

    /// The localized name of the role, case by case, so that a new role fails the build here.
    func title(bundle: Bundle = .module) -> String {
        switch self {
        case .owner: String(localized: "sharing.role.owner", bundle: bundle)
        case .editor: String(localized: "sharing.role.editor", bundle: bundle)
        case .viewer: String(localized: "sharing.role.viewer", bundle: bundle)
        }
    }
}
