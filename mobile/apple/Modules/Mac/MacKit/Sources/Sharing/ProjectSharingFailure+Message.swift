import CoreKit

extension ProjectSharingFailure {

    /// The localized message: what the server refused, else the failure's kind.
    public var macMessage: String {
        guard let refusal else { return kind.macMessage }
        return switch refusal {
        case .notFound: String(localized: "sharing.refusal.notFound", bundle: .module)
        case .ownerRequired: String(localized: "sharing.refusal.ownerRequired", bundle: .module)
        case .ownerCannotLeave: String(localized: "sharing.refusal.ownerCannotLeave", bundle: .module)
        case .memberIsOwner: String(localized: "sharing.refusal.memberIsOwner", bundle: .module)
        case .rateLimited: String(localized: "sharing.refusal.rateLimited", bundle: .module)
        case .validationFailed: String(localized: "sharing.refusal.validationFailed", bundle: .module)
        case .notShareable: String(localized: "sharing.refusal.notShareable", bundle: .module)
        case .transferRunning: String(localized: "sharing.refusal.transferRunning", bundle: .module)
        case .alreadyShared: String(localized: "sharing.refusal.alreadyShared", bundle: .module)
        case .notShared: String(localized: "sharing.refusal.notShared", bundle: .module)
        }
    }
}
