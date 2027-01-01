import Foundation

/// What the app does with notifications apart from showing them, decided in the shared layer: registering this
/// device's APNs token, planning the reminders the device schedules itself from the data it keeps offline, reading the
/// number on its icon, telling when that data may have changed and where a tapped notification leads. A read that
/// failed answers nil, so the device keeps what it has.
@MainActor
public protocol DeviceNotificationService: AnyObject {

    /// Uploads `deviceToken` for the signed-in person; answers whether the server registered it.
    func register(deviceToken: Data, environment: PushEnvironment) async -> Bool

    /// The reminders to schedule from `date` on, soonest first, replacing every one scheduled before.
    func reminders(from date: Date) async -> [DeviceReminder]?

    /// The planned nights from the one whose wake time is not before `date`, for a week (none while the plan is off),
    /// with the shortcut triggers and the Sleep Focus switch of the sleep settings.
    func sleepSchedule(from date: Date) async -> SleepSchedule?

    /// Yields each time the data the reminders are planned from may have changed: a write, a change the server
    /// announced, a connection that came back. It ends when the iterating task is cancelled.
    func dataChanges() -> AsyncStream<Void>

    /// The number for the app icon, `0` for none.
    func badge() async -> Int?

    /// Where a notification with `payload` (`NotificationPayload.strings(of:)` of its user info) leads, or nil.
    func target(of payload: [String: String]) -> NotificationTarget?

    /// Whether a notification with `payload` is of the space `spaceId`.
    func belongs(_ payload: [String: String], toSpace spaceId: String) -> Bool

    /// The `userInfo` of the local notification of `reminder`, which `target(of:)` reads back when it is tapped.
    func userInfo(of reminder: DeviceReminder) -> [String: String]

    /// What a silent push with `payload` asks the device to read again, or nil when it asks for nothing.
    func resync(of payload: [String: String]) -> DeviceResync?
}
