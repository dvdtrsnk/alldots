#if os(iOS)
import AppIntents

/// The Stop button of a sleep alarm's alert. When the person asked for the Sleep Focus to be turned off, it notes the
/// stop and brings the app forward, whose scene then opens the shortcut that does it; otherwise it does nothing, so a
/// stop never opens the app for a person who did not ask. The system stops the alarm itself.
struct StopSleepAlarmIntent: LiveActivityIntent {

    /// App Intents resolve a title in the main bundle, so the app's catalog holds this key as well as CoreKit's.
    static let title: LocalizedStringResource = "alarm.stop"
    static var supportedModes: IntentModes { [.background, .foreground(.dynamic)] }

    func perform() async throws -> some IntentResult {
        if SleepModeOff.standard.request() {
            try await continueInForeground(alwaysConfirm: false)
        }
        return .result()
    }
}
#endif
