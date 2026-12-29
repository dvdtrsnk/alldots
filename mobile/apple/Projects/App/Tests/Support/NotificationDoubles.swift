import CoreKit
import Foundation

@testable import Alldots

struct Registration: Equatable {

    let token: Data
    let environment: PushEnvironment
}

@MainActor
final class ServiceSpy: DeviceNotificationService, SleepAlarmService, TaskAlarmService, AppPreferencesService {

    func belongs(_ payload: [String: String], toSpace spaceId: String) -> Bool { payload["space_id"] == spaceId }

    // MARK: - Properties
    var reminders: [DeviceReminder]? = []
    var badge: Int?
    /// Whether a read of the reminders waits for `releaseReminders()`.
    var holdsReminders = false
    private var heldReads: [CheckedContinuation<Void, Never>] = []
    private let changes = AsyncStream<Void>.makeStream()
    var alarmResult: SleepAlarmSyncResult? = .synced
    private(set) var alarmRuns: [AlarmRun] = []
    /// Whether a removal of the sleep alarms waits for `releaseRemoval()` after it started.
    var holdsRemoval = false
    private var heldRemovals: [CheckedContinuation<Void, Never>] = []
    /// Whether a removal of the sleep alarms ran in a cancelled task.
    private(set) var removalSawCancellation = false
    /// What a run of the task alarms answers: the reminders whose alarm the device holds.
    var taskAlarmOutcome: TaskAlarmOutcome? = TaskAlarmOutcome(result: .synced, ringing: [])
    private(set) var taskAlarmRuns: [AlarmRun] = []
    var alarmRunCount: Int { alarmRuns.filter { $0 == .sync }.count }
    private(set) var registrations: [Registration] = []
    /// What `register(deviceToken:environment:)` answers: whether the server took the token.
    var registers = true
    private(set) var reminderReads = 0
    private let preferenceChanges = AsyncStream<Void>.makeStream()
    /// What a run of the preferences sync answers.
    var preferencesResult: AppPreferencesSyncResult? = .synced
    private(set) var preferenceRuns: [AlarmRun] = []
    var preferenceSyncCount: Int { preferenceRuns.filter { $0 == .sync }.count }

    // MARK: - Protocol conformance
    func register(deviceToken: Data, environment: PushEnvironment) async -> Bool {
        registrations.append(Registration(token: deviceToken, environment: environment))
        return registers
    }

    func reminders(from date: Date) async -> [DeviceReminder]? {
        reminderReads += 1
        if holdsReminders {
            await withCheckedContinuation { heldReads.append($0) }
        }
        return reminders
    }

    var moments: [SleepMoment]? = []
    var triggers: [SleepShortcutTrigger] = []
    var turnsOffSleepFocus = false

    /// What the server's sleep data plans: nil while `moments` is nil, as a read that failed.
    func sleepSchedule(from date: Date) async -> SleepSchedule? {
        moments.map { SleepSchedule(moments: $0, triggers: triggers, turnsOffSleepFocus: turnsOffSleepFocus) }
    }

    func dataChanges() -> AsyncStream<Void> { changes.stream }

    // MARK: - Methods
    func announceChange() {
        changes.continuation.yield()
    }

    func releaseReminders() {
        holdsReminders = false
        heldReads.forEach { $0.resume() }
        heldReads = []
    }

    func badge() async -> Int? { badge }

    func target(of payload: [String: String]) -> NotificationTarget? {
        if let event = payload["event_id"] { return .event(id: event, spaceId: payload["space_id"]) }
        if let task = payload["task_id"] { return .task(id: task, spaceId: payload["space_id"]) }
        return nil
    }

    func userInfo(of reminder: DeviceReminder) -> [String: String] {
        switch reminder.kind {
        case .event: ["event_id": reminder.itemId].merging(spaceEntry(of: reminder)) { $1 }
        case .task: ["task_id": reminder.itemId].merging(spaceEntry(of: reminder)) { $1 }
        case .bedtime: [:]
        }
    }

    private func spaceEntry(of reminder: DeviceReminder) -> [String: String] {
        reminder.spaceId.map { ["space_id": $0] } ?? [:]
    }

    func resync(of payload: [String: String]) -> DeviceResync? {
        switch payload["kind"] {
        case "remindersResync": .reminders
        case "sleepResync": .sleepAlarms
        default: nil
        }
    }

    func syncSleepAlarms() async -> SleepAlarmSyncResult? {
        alarmRuns.append(.sync)
        return alarmResult
    }

    func removeSleepAlarms() async -> SleepAlarmSyncResult? {
        if Task.isCancelled { removalSawCancellation = true }
        alarmRuns.append(.removal)
        if holdsRemoval {
            await withCheckedContinuation { heldRemovals.append($0) }
        }
        return alarmResult
    }

    func releaseRemoval() {
        holdsRemoval = false
        heldRemovals.forEach { $0.resume() }
        heldRemovals = []
    }

    func syncAppPreferences() async -> AppPreferencesSyncResult? {
        preferenceRuns.append(.sync)
        return preferencesResult
    }

    func forgetAppPreferences() async {
        preferenceRuns.append(.removal)
    }

    func appPreferenceChanges() -> AsyncStream<Void> { preferenceChanges.stream }

    /// The device's copy of the preferences changed.
    func announcePreferenceChange() {
        preferenceChanges.continuation.yield()
    }

    func syncTaskAlarms() async -> TaskAlarmOutcome? {
        taskAlarmRuns.append(.sync)
        return taskAlarmOutcome
    }

    func removeTaskAlarms() async -> TaskAlarmOutcome? {
        taskAlarmRuns.append(.removal)
        return taskAlarmOutcome
    }
}

enum AlarmRun: Equatable {

    case sync
    case removal
}

final class CenterSpy: LocalNotificationCenter, @unchecked Sendable {

    // MARK: - Properties
    // Unchecked: each test awaits every call before the next one and before it reads, so no two calls overlap.
    private var authorized: Bool
    private let grants: Bool
    private var undecided: Bool
    var pending: [LocalNotification] = []
    private(set) var authorizationRequests = 0
    private(set) var removed: [[String]] = []
    private(set) var deliveredRemovals = 0
    var delivered: [LocalNotification] = []
    private(set) var scheduled: [LocalNotification] = []
    private(set) var badges: [Int] = []

    // MARK: - Init
    init(authorized: Bool, grants: Bool, undecided: Bool = false) {
        self.authorized = authorized
        self.grants = grants
        self.undecided = undecided
    }

    // MARK: - Protocol conformance
    func isAuthorized() async -> Bool { authorized }

    func isUndecided() async -> Bool { undecided }

    func requestAuthorization() async -> Bool {
        authorizationRequests += 1
        undecided = false
        authorized = authorized || grants
        return authorized
    }

    func pending() async -> [LocalNotification] { pending }

    func removePending(_ identifiers: [String]) {
        removed.append(identifiers)
        pending.removeAll { identifiers.contains($0.identifier) }
    }

    func delivered() async -> [LocalNotification] { delivered }

    func removeAllDelivered() {
        deliveredRemovals += 1
    }

    func removeDelivered(_ identifiers: [String]) {
        delivered.removeAll { identifiers.contains($0.identifier) }
    }

    func schedule(_ notification: LocalNotification) async {
        scheduled.append(notification)
        pending.removeAll { $0.identifier == notification.identifier }
        let triggerDate = Date(timeIntervalSince1970: notification.date.timeIntervalSince1970.rounded(.down))
        pending.append(
            LocalNotification(
                identifier: notification.identifier,
                title: notification.title,
                body: notification.body,
                userInfo: notification.userInfo,
                date: triggerDate
            )
        )
    }

    func setBadge(_ count: Int) async {
        badges.append(count)
    }
}
