import Foundation
@preconcurrency internal import SharedSDK

/// The Kotlin `DeviceNotifications`, `SleepAlarmSync`, `TaskAlarmSync` and `AppPreferencesSync` of the process as a
/// `DeviceNotificationService`, a `SleepAlarmService`, a `TaskAlarmService` and an `AppPreferencesService`. Their
/// calls go out with the session the windows sign in to and read through the offline data the windows keep
/// (`OfflineDirectory`), so reminders are planned without a connection too; it shares the stored push subscription with
/// their screen model factories, whose sign-out revokes it.
@MainActor
public final class SharedDeviceNotifications {

    // MARK: - Dependencies
    let notifications: SharedSDK.DeviceNotifications
    let sleepAlarms: SharedSDK.SleepAlarmSync
    let taskAlarms: SharedSDK.TaskAlarmSync
    let appPreferences: SharedSDK.AppPreferencesSync
    let preferenceChanges: AppPreferenceChanges
    /// The wake missions, the alarms and the microphone, which the process's owner hands to every scene's model
    /// factory.
    public let deviceServices: DeviceServices
    private let platform: SharedSDK.AppPlatform

    // MARK: - Init
    /// `sessionStore` must be the store of the windows' `SharedScreenModelFactory`.
    public convenience init(sessionStore: SharedScreenModelFactory.SessionStore = .launched) {
        if sessionStore == .keychain { _ = UITestLaunch.endedStoredSession }
        let sdk = switch sessionStore {
        case .keychain:
            SharedSDK.DevicePushSDK(
                sessionStorage: KeychainSessionStorage(),
                subscriptions: DefaultsPushSubscriptionStorage(),
                alarms: DeviceAlarmScheduler(),
                sleepAlarmLedger: DefaultsSleepAlarmLedger(),
                wakeStorage: DefaultsWakeStorage(),
                appPreferencesStorage: DefaultsAppPreferencesStorage(),
                dataDirectory: OfflineDirectory.path()
            )
        case .memory:
            SharedDeviceNotifications.memorySDK(wakeStorage: SharedSDK.InMemoryWakeStorage())
        }
        self.init(sdk: sdk, changes: AppPreferenceChanges())
    }

    /// Process services over memory only, whose wake settings start as one that asks for a scanned code among `codes`.
    convenience init(memoryWakeCodes codes: [String]) {
        let storage = SharedSDK.InMemoryWakeStorage()
        storage.saveSettings(settings: SharedSDK.WakeSettings(requiresCode: true, codes: codes))
        self.init(sdk: Self.memorySDK(wakeStorage: storage), changes: AppPreferenceChanges())
    }

    private init(sdk: SharedSDK.DevicePushSDK, changes: AppPreferenceChanges) {
        notifications = sdk.notifications
        sleepAlarms = sdk.sleepAlarms
        taskAlarms = sdk.taskAlarms
        appPreferences = sdk.appPreferences
        preferenceChanges = changes
        deviceServices = DeviceServices(
            wake: sdk.wake,
            sleepAlarms: sdk.sleepAlarms,
            debugAlarms: sdk.debugAlarms,
            microphone: SharedSDK.Microphone(device: DeviceAudioRecorder())
        )
        platform = DeviceIdentity.current().platform
    }

    private static func memorySDK(wakeStorage: SharedSDK.WakeStorage) -> SharedSDK.DevicePushSDK {
        SharedSDK.DevicePushSDK(
            sessionStorage: SharedSDK.InMemorySessionStorage(),
            subscriptions: SharedSDK.InMemoryPushSubscriptionStorage(),
            alarms: SharedSDK.UnavailableDeviceAlarms(),
            sleepAlarmLedger: SharedSDK.InMemorySleepAlarmLedger(),
            wakeStorage: wakeStorage,
            appPreferencesStorage: SharedSDK.InMemoryAppPreferencesStorage(),
            dataDirectory: nil
        )
    }
}

// MARK: - Protocol conformance
extension SharedDeviceNotifications: DeviceNotificationService {

    public func register(deviceToken: Data, environment: PushEnvironment) async -> Bool {
        let registered = try? await notifications.register(
            deviceToken: Self.hex(deviceToken),
            environment: Self.environment(environment),
            platform: platform
        )
        return registered?.boolValue ?? false
    }

    public func reminders(from date: Date) async -> [DeviceReminder]? {
        guard let read = try? await notifications.reminders(from: Self.instant(date)) else { return nil }
        return read.compactMap(Self.reminder)
    }

    public func sleepSchedule(from date: Date) async -> SleepSchedule? {
        guard let read = try? await notifications.sleepSchedule(from: Self.instant(date)) else { return nil }
        return Self.sleepSchedule(read)
    }

    public func dataChanges() -> AsyncStream<Void> {
        relay(notifications.changes, buffering: .bufferingNewest(1)) { _ in () }
    }

    public func badge() async -> Int? {
        guard let badge = try? await notifications.badge() else { return nil }
        return badge.intValue
    }

    public func target(of payload: [String: String]) -> NotificationTarget? {
        notifications.target(payload: payload).map(Self.target)
    }

    public func belongs(_ payload: [String: String], toSpace spaceId: String) -> Bool {
        notifications.belongs(payload: payload, spaceId: spaceId)
    }

    public func userInfo(of reminder: DeviceReminder) -> [String: String] {
        notifications.payload(reminder: Self.sharedReminder(reminder))
    }

    public func resync(of payload: [String: String]) -> DeviceResync? {
        notifications.resync(payload: payload).map(Self.resync)
    }
}

// MARK: - Protocol conformance
extension SharedDeviceNotifications: SleepAlarmService {

    public func syncSleepAlarms() async -> SleepAlarmSyncResult? {
        do {
            return Self.result(try await sleepAlarms.sync())
        } catch {
            return nil
        }
    }

    public func removeSleepAlarms() async -> SleepAlarmSyncResult? {
        do {
            return Self.result(try await sleepAlarms.signedOut())
        } catch {
            return nil
        }
    }
}

// MARK: - Protocol conformance
extension SharedDeviceNotifications: TaskAlarmService {

    public func syncTaskAlarms() async -> TaskAlarmOutcome? {
        do {
            return Self.outcome(try await taskAlarms.sync())
        } catch {
            return nil
        }
    }

    public func removeTaskAlarms() async -> TaskAlarmOutcome? {
        do {
            return Self.outcome(try await taskAlarms.signedOut())
        } catch {
            return nil
        }
    }
}

// MARK: - Protocol conformance
extension SharedDeviceNotifications: AppPreferencesService {

    public func syncAppPreferences() async -> AppPreferencesSyncResult? {
        do {
            return Self.preferencesResult(try await appPreferences.sync())
        } catch {
            return nil
        }
    }

    public func forgetAppPreferences() async {
        _ = try? await appPreferences.signedOut()
    }

    public func appPreferenceChanges() -> AsyncStream<Void> {
        preferenceChanges.stream()
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedDeviceNotifications {

    static func preferencesResult(_ result: SharedSDK.AppPreferencesSyncResult) -> AppPreferencesSyncResult {
        switch result {
        case .synced: .synced
        case .failed: .failed
        }
    }

    /// The token's bytes in lower-case hex, as APNs addresses a device.
    static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }

    static func environment(_ environment: PushEnvironment) -> SharedSDK.ApnsEnvironment {
        switch environment {
        case .sandbox: .sandbox
        case .production: .production
        }
    }

    static func target(_ target: any SharedSDK.NotificationTarget) -> NotificationTarget {
        switch onEnum(of: target) {
        case .event(let event): .event(id: event.eventId, spaceId: event.spaceId)
        case .task(let task): .task(id: task.taskId, spaceId: task.spaceId)
        case .invitations: .invitations
        case .projectInvitations: .projectInvitations
        case .project(let project): .project(id: project.projectId, spaceId: project.spaceId)
        case .projects: .projects
        case .item(let item): .item(id: item.itemId, databaseKey: item.databaseKey, spaceId: item.spaceId)
        case .approval(let approval): .approval(id: approval.approvalId, spaceId: approval.spaceId)
        }
    }

    static func resync(_ resync: SharedSDK.DeviceResync) -> DeviceResync {
        switch resync {
        case .reminders: .reminders
        case .sleepAlarms: .sleepAlarms
        }
    }

    static func result(_ result: SharedSDK.SleepAlarmSyncResult) -> SleepAlarmSyncResult {
        switch result {
        case .synced: .synced
        case .unsupported: .unsupported
        case .readFailed: .readFailed
        case .notAuthorized: .notAuthorized
        case .limitReached: .limitReached
        case .deviceFailed: .deviceFailed
        }
    }

    static func outcome(_ outcome: SharedSDK.TaskAlarmSyncOutcome) -> TaskAlarmOutcome {
        TaskAlarmOutcome(result: result(outcome.result), ringing: Set(outcome.ringing))
    }

    static func instant(_ date: Date) -> String {
        date.formatted(.iso8601)
    }

    /// The server writes instants with milliseconds; one without them is read too. A reminder whose instants cannot
    /// be read is left out.
    static func date(_ instant: String) -> Date? {
        if let date = try? Date(instant, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            return date
        }
        return try? Date(instant, strategy: .iso8601)
    }

    static func reminder(_ reminder: SharedSDK.DeviceReminder) -> DeviceReminder? {
        guard let fireAt = date(reminder.fireAt), let startsAt = date(reminder.startsAt) else { return nil }
        return DeviceReminder(
            identifier: reminder.identifier,
            kind: kind(reminder.kind),
            itemId: reminder.itemId,
            title: reminder.title,
            fireAt: fireAt,
            startsAt: startsAt,
            spaceId: reminder.spaceId
        )
    }

    /// A night whose instants cannot be read is left out.
    static func sleepSchedule(_ schedule: SharedSDK.DeviceSleepSchedule) -> SleepSchedule {
        SleepSchedule(
            moments: schedule.moments.compactMap(sleepMoment),
            triggers: schedule.triggers.map(SleepShortcutTrigger.init),
            turnsOffSleepFocus: schedule.turnsOffSleepFocus
        )
    }

    static func sleepMoment(_ moment: SharedSDK.DeviceSleepMoment) -> SleepMoment? {
        guard let bedAt = date(moment.bedAt), let wakeAt = date(moment.wakeAt) else { return nil }
        return SleepMoment(
            night: moment.night,
            bedAt: bedAt,
            wakeAt: wakeAt,
            alarm: moment.alarm,
            skippedTriggerIds: Set(moment.skippedTriggerIds)
        )
    }

    static func kind(_ kind: SharedSDK.DeviceReminderKind) -> DeviceReminderKind {
        switch kind {
        case .event: .event
        case .task: .task
        case .bedtime: .bedtime
        }
    }

    static func sharedKind(_ kind: DeviceReminderKind) -> SharedSDK.DeviceReminderKind {
        switch kind {
        case .event: .event
        case .task: .task
        case .bedtime: .bedtime
        }
    }

    static func sharedReminder(_ reminder: DeviceReminder) -> SharedSDK.DeviceReminder {
        SharedSDK.DeviceReminder(
            identifier: reminder.identifier,
            kind: sharedKind(reminder.kind),
            itemId: reminder.itemId,
            title: reminder.title,
            fireAt: instant(reminder.fireAt),
            startsAt: instant(reminder.startsAt),
            spaceId: reminder.spaceId
        )
    }
}
