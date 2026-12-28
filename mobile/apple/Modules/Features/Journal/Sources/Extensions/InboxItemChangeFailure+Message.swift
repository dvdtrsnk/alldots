import CoreKit
import Foundation

extension InboxItemChangeFailure {

    /// Why the change of a captured item was not written: over its card in a space, else the text of the failure.
    var message: String {
        switch refusal {
        case .cardInSpace: String(localized: "journal.inbox.refusal.cardInSpace", bundle: .module)
        case .cardEnteringSpace: String(localized: "journal.inbox.refusal.cardEnteringSpace", bundle: .module)
        case nil: FailureKind.message(for: kind)
        }
    }
}
