import CoreKit
import Foundation

// MARK: - Message
extension SpaceFailure {

    /// The localized message for a failure: the reason the server gave when there is one, else the one of its kind.
    var message: String {
        guard let refusal else { return FailureKind.message(for: kind) }
        return refusal.message
    }
}

// MARK: - Refusal
extension SpaceRefusal {

    /// The localized message for each reason, case by case, so that a new reason fails the build here.
    var message: String {
        switch self {
        case .notFound: String(localized: "spaces.refusal.notFound", bundle: .module)
        case .ownerRequired: String(localized: "spaces.refusal.ownerRequired", bundle: .module)
        case .ownerCannotLeave: String(localized: "spaces.refusal.ownerCannotLeave", bundle: .module)
        case .memberIsOwner: String(localized: "spaces.refusal.memberIsOwner", bundle: .module)
        case .rateLimited: String(localized: "spaces.refusal.rateLimited", bundle: .module)
        case .validationFailed: String(localized: "spaces.refusal.validationFailed", bundle: .module)
        case .transferRunning: String(localized: "spaces.refusal.transferRunning", bundle: .module)
        }
    }
}
