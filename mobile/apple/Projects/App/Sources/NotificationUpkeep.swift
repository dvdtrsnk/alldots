import SwiftUI

/// Keeps the notifications of the process in step while a signed-in scene is on screen: the reminders, the icon's
/// number and the system alarms of the sleep plan are reconciled when the scene shows its tabs and each time it becomes
/// active again. The reconcile belongs to the process, so a scene that leaves does not stop it.
struct NotificationUpkeep: ViewModifier {

    // MARK: - Dependencies
    let notifications: AppNotifications?
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - Body
    func body(content: Content) -> some View {
        content.onChange(of: scenePhase, initial: true) { _, phase in
            guard phase == .active else { return }
            notifications?.reconcile()
        }
    }
}
