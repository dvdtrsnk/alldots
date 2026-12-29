@testable import AlldotsMac
import CoreKit
import Foundation

/// The shared notification and preferences services as a test scripts them.
@MainActor
final class ServiceDouble: DeviceNotificationService, AppPreferencesService {

    // MARK: - Properties
    var planned: [DeviceReminder]? = []
    private(set) var reads = 0
    private(set) var forgotten = 0
    private(set) var syncs = 0
    /// Tells a change of the kept data, or of the preferences.
    let data = AsyncStream.makeStream(of: Void.self)
    let changedPreferences = AsyncStream.makeStream(of: Void.self)

    // MARK: - DeviceNotificationService
    func register(deviceToken: Data, environment: PushEnvironment) async -> Bool { false }

    func reminders(from date: Date) async -> [DeviceReminder]? {
        reads += 1
        return planned
    }

    func sleepSchedule(from date: Date) async -> SleepSchedule? { nil }

    func dataChanges() -> AsyncStream<Void> { data.stream }

    func badge() async -> Int? { 7 }

    func target(of payload: [String: String]) -> NotificationTarget? { nil }

    func userInfo(of reminder: DeviceReminder) -> [String: String] { ["id": reminder.itemId] }

    func belongs(_ payload: [String: String], toSpace spaceId: String) -> Bool { payload["space_id"] == spaceId }

    func resync(of payload: [String: String]) -> DeviceResync? { nil }

    // MARK: - AppPreferencesService
    func syncAppPreferences() async -> AppPreferencesSyncResult? {
        syncs += 1
        return .synced
    }

    func forgetAppPreferences() async { forgotten += 1 }

    func appPreferenceChanges() -> AsyncStream<Void> { changedPreferences.stream }
}

/// The system's notification center with the permission given.
@MainActor
final class CenterDouble: LocalNotificationCenter {

    // MARK: - Properties
    var held: [String: LocalNotification] = [:]
    private(set) var scheduled: [String] = []
    private(set) var badge: Int?

    // MARK: - LocalNotificationCenter
    func isAuthorized() async -> Bool { true }

    func isUndecided() async -> Bool { false }

    func requestAuthorization() async -> Bool { true }

    func pending() async -> [LocalNotification] { Array(held.values) }

    nonisolated func removePending(_ identifiers: [String]) {
        MainActor.assumeIsolated { identifiers.forEach { held[$0] = nil } }
    }

    /// What Notification Center shows, and what was removed from it.
    var shown: [LocalNotification] = []
    private(set) var removed: [String] = []

    func delivered() async -> [LocalNotification] { shown }

    nonisolated func removeAllDelivered() {}

    nonisolated func removeDelivered(_ identifiers: [String]) {
        MainActor.assumeIsolated { removed += identifiers }
    }

    func schedule(_ notification: LocalNotification) async {
        scheduled.append(notification.identifier)
        held[notification.identifier] = notification
    }

    func setBadge(_ count: Int) async { badge = count }
}
