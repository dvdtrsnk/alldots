import AppIntents
import CoreKit
import Foundation

/// Takes the notification of a sleep shortcut trigger out of the notification centre, as the first action of the
/// shortcut that the notification started: the shortcut does what the person wanted and the notification does not stay
/// behind. It finds the notification by the code of the trigger ("2A"), which the notification's text ends with and the
/// shortcut filters on.
struct ClearTriggerNotificationIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.clearTrigger.title"
    static let description = IntentDescription("intent.clearTrigger.description")
    static let supportedModes: IntentModes = .background

    // MARK: - Parameters
    @Parameter(title: "intent.clearTrigger.code")
    var code: String

    // MARK: - Methods
    func perform() async throws -> some IntentResult {
        await Self.clear(code: code, in: SystemNotificationCenter())
        return .result()
    }

    /// Removes the shown notifications of the triggers with `code`; those of other triggers stay.
    static func clear(code: String, in center: any LocalNotificationCenter) async {
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !code.isEmpty else { return }
        let suffix = "(\(code))"
        let matching = await center.delivered().filter {
            $0.identifier.hasPrefix(SleepTriggerPlan.identifierPrefix) && $0.body.hasSuffix(suffix)
        }
        if !matching.isEmpty { center.removeDelivered(matching.map(\.identifier)) }
    }
}
