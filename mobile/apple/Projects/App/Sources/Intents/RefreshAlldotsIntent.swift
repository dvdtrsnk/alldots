import AppIntents
import CoreKit
import Foundation

/// Brings the device up to date without opening the app, as a Shortcuts automation or the Action button runs it: sends
/// the Inbox captures that wait in the device's outbox and reconciles the notification centre, so the reminders, the
/// icon's number and the sleep alarms follow the data the device keeps. Each step gets a few seconds and goes on after
/// the answer.
struct RefreshAlldotsIntent: AppIntent {

    // MARK: - Shared
    static let title: LocalizedStringResource = "intent.refresh.title"
    static let description = IntentDescription("intent.refresh.description")
    static let supportedModes: IntentModes = .background
    /// The refresh reads the person's session, so the device must be unlocked.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    /// How long a run waits for the notifications to be reconciled before it answers.
    private static let reconcileWait: Duration = .seconds(5)

    // MARK: - Methods
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard InboxShortcutCapture.shared.isSignedIn else { return .result(dialog: "intent.refresh.signIn") }
        await Self.refresh(captures: InboxShortcutCapture.shared, notifications: .shared)
        return .result(dialog: "intent.refresh.done")
    }

    /// Sends the waiting captures for at most a few seconds while the notifications are reconciled, then waits for the
    /// reconcile at most `reconcileWait`.
    @MainActor
    static func refresh(captures: any WaitingCaptures, notifications: AppNotifications) async {
        notifications.reconcileInBackground()
        await AddToInboxIntent.sendBriefly(captures)
        await notifications.reconcile(within: reconcileWait)
    }
}
