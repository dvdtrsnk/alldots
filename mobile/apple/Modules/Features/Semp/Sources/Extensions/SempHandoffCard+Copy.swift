import CoreKit
import Foundation

// MARK: - Copy
extension SempHandoffCard {

    /// Whether the handed-off work was finished or failed.
    var title: String {
        switch state {
        case .done: String(localized: "semp.handoff.done", bundle: .module)
        case .failed: String(localized: "semp.handoff.failed", bundle: .module)
        }
    }

    /// The space and the project the work was handed off to, as far as they have names; nil when neither has one.
    var place: String? {
        let names = [spaceName, projectName].compactMap(\.self)
        return names.isEmpty ? nil : names.joined(separator: " \u{00B7} ")
    }

    /// Why the run failed; nil when it did not, or when the app has no wording for the reason.
    var failureReason: String? {
        switch errorCode {
        case "budgetExceeded": String(localized: "semp.handoff.error.budgetExceeded", bundle: .module)
        case "modelError": String(localized: "semp.handoff.error.modelError", bundle: .module)
        case "cancelled": String(localized: "semp.handoff.error.cancelled", bundle: .module)
        case "interrupted": String(localized: "semp.handoff.error.interrupted", bundle: .module)
        default: nil
        }
    }
}
