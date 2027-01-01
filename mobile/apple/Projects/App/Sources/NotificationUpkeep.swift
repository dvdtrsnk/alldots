import SwiftUI

/// Keeps the notifications of the process in step while a signed-in scene is on screen: the reminders, the icon's
/// number and the system alarms of the sleep plan are reconciled when the scene shows its tabs and each time it becomes
/// active again, and a person never asked is asked for the permission to notify. A scene that becomes active also
/// runs the shortcut that turns the Sleep Focus off when the alarm's Stop button asked for it. The reconcile belongs
/// to the process, so a scene that leaves does not stop it. It tells the process whose tabs the scene shows before it
/// reconciles, so the notifications and alarms of a person who was signed in before are gone by then.
struct NotificationUpkeep: ViewModifier {

    // MARK: - Dependencies
    let notifications: AppNotifications?
    /// The person the scene is signed in as, in `AppNotifications.account(of:)`'s terms.
    let account: String
    /// The sign-in the scene shows.
    let signIn: Int
    /// Stands for the scene while it shows its tabs; it goes with them, also when the window is closed.
    @State private var scene = NSObject()
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .onChange(of: scenePhase, initial: true) { _, phase in
                notifications?.signedIn(as: account, signIn: signIn, scene: scene)
                guard phase == .active else { return }
                SleepModeOffRunner.run()
                notifications?.reconcile()
                Task { await notifications?.askForPermissionIfUndecided() }
            }
            // The server tells another e-mail for the session than the device kept.
            .onChange(of: account) { _, account in
                notifications?.signedIn(as: account, signIn: signIn, scene: scene)
                notifications?.reconcile()
            }
    }
}
