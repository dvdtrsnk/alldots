import CoreKit
import Foundation

// MARK: - Message
extension ProjectTreeRefusal {

    /// The localized reason a project could not be put under another.
    var message: String {
        switch self {
        case .ownParent: String(localized: "collection.tree.refusal.ownParent", bundle: .module)
        case .systemNotNestable: String(localized: "collection.tree.refusal.systemNotNestable", bundle: .module)
        case .cycle: String(localized: "collection.tree.refusal.cycle", bundle: .module)
        case .depthExceeded: String(localized: "collection.tree.refusal.depthExceeded", bundle: .module)
        }
    }
}
