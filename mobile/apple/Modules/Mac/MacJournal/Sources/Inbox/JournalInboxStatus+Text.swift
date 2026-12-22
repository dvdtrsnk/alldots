import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Text
extension JournalInboxStatus {

    /// Where the item stands, in words; nil when there is nothing to say.
    var message: String? {
        switch self {
        case .none: nil
        case .waiting: String(localized: "journal.inbox.status.waiting", bundle: .module)
        case .pending: String(localized: "journal.inbox.status.pending", bundle: .module)
        case .failed: String(localized: "journal.inbox.status.failed", bundle: .module)
        case .needsClarification: String(localized: "journal.inbox.status.needsClarification", bundle: .module)
        case .proposed: String(localized: "journal.inbox.status.proposed", bundle: .module)
        case .confirmed: String(localized: "journal.inbox.status.confirmed", bundle: .module)
        case .rejected: String(localized: "journal.inbox.status.rejected", bundle: .module)
        case .invalid: String(localized: "journal.inbox.status.invalid", bundle: .module)
        }
    }

    var color: Color {
        switch self {
        case .failed, .invalid, .rejected: Theme.Colors.destructive
        case .proposed, .needsClarification: Theme.Colors.appAccent
        case .none, .waiting, .pending, .confirmed: Theme.Colors.secondaryText
        }
    }
}
