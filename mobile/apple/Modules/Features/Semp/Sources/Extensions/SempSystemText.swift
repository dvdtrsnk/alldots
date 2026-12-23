import Foundation

/// The app's words for the system messages of a chat, which the server names by a key.
enum SempSystemText {

    /// The text of the message `key` names, or nil when the app has no wording for it.
    static func text(for key: String?) -> String? {
        switch key {
        case "approval.outcome.executed": String(localized: "semp.system.executed", bundle: .module)
        case "approval.outcome.rejected": String(localized: "semp.system.rejected", bundle: .module)
        case "approval.outcome.conflict": String(localized: "semp.system.conflict", bundle: .module)
        case "handoff.outcome.done": String(localized: "semp.handoff.done", bundle: .module)
        case "handoff.outcome.error": String(localized: "semp.handoff.failed", bundle: .module)
        default: nil
        }
    }
}
