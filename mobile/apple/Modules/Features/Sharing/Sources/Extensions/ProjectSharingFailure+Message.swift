import CoreKit
import Foundation

// MARK: - Message
extension FailureKind {

    /// The localized message for a failure: `failure` is the expected failure, or `nil` for an unexpected one.
    static func message(for failure: FailureKind?, bundle: Bundle = .module) -> String {
        switch failure {
        case .unavailable: String(localized: "failure.unavailable", bundle: bundle)
        case .invalidData: String(localized: "failure.invalidData", bundle: bundle)
        case .unauthorized: String(localized: "failure.unauthorized", bundle: bundle)
        case .notFound: String(localized: "failure.notFound", bundle: bundle)
        case .rejected: String(localized: "failure.rejected", bundle: bundle)
        case nil: String(localized: "failure.unexpected", bundle: bundle)
        }
    }
}

// MARK: - Failure
extension ProjectSharingFailure {

    /// The localized message for a failure: the reason the server gave when there is one, else the one of its kind.
    func message(bundle: Bundle = .module) -> String {
        guard let refusal else { return FailureKind.message(for: kind, bundle: bundle) }
        return refusal.message(bundle: bundle)
    }
}

// MARK: - Refusal
extension ProjectSharingRefusal {

    /// The localized message for each reason, case by case, so that a new reason fails the build here.
    func message(bundle: Bundle = .module) -> String {
        switch self {
        case .notFound: String(localized: "sharing.refusal.notFound", bundle: bundle)
        case .ownerRequired: String(localized: "sharing.refusal.ownerRequired", bundle: bundle)
        case .ownerCannotLeave: String(localized: "sharing.refusal.ownerCannotLeave", bundle: bundle)
        case .memberIsOwner: String(localized: "sharing.refusal.memberIsOwner", bundle: bundle)
        case .rateLimited: String(localized: "sharing.refusal.rateLimited", bundle: bundle)
        case .validationFailed: String(localized: "sharing.refusal.validationFailed", bundle: bundle)
        case .notShareable: String(localized: "sharing.refusal.notShareable", bundle: bundle)
        case .transferRunning: String(localized: "sharing.refusal.transferRunning", bundle: bundle)
        case .alreadyShared: String(localized: "sharing.refusal.alreadyShared", bundle: bundle)
        case .notShared: String(localized: "sharing.refusal.notShared", bundle: bundle)
        }
    }
}
