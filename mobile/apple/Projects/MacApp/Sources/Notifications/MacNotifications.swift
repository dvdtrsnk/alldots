import Combine
import CoreKit
import Foundation
import UserNotifications

/// The notifications of the app on the Mac: the permission, the reminders it schedules itself, the number on its Dock
/// icon and the notification the person clicked. What each step reads, which reminders there are and where a click
/// leads is decided by the shared `DeviceNotificationService`, which plans from the data the device keeps offline;
/// this class only carries it to the system. The Mac takes no silent pushes and rings no alarms: a task whose reminder
/// rings as an alarm on the iPhone reminds here with a notification.
///
/// `reconcile()` runs when someone is signed in, when the app becomes active, a short while after the kept data may
/// have changed and when the clock or the time zone changes. Runs never overlap: a request while one runs makes it run
/// once more. What it schedules belongs to the person signed in and goes when the session ends or another person's
/// begins.
@MainActor
final class MacNotifications {

    /// The prefix of the identifiers of the reminders, so a new plan replaces only them.
    static let reminderPrefix = "reminder."
    private static let ownerKey = "cz.alldots.notifications.owner"

    // MARK: - Dependencies
    private let service: any DeviceNotificationService
    private let preferences: any AppPreferencesService
    private let center: any LocalNotificationCenter
    private let defaults: UserDefaults
    private let now: @MainActor () -> Date
    /// How long a change of the kept data waits for the next, so a burst of writes plans once.
    private let changeDelay: Duration

    // MARK: - State
    /// Opens what a clicked notification leads to.
    var openTarget: @MainActor (NotificationTarget) -> Void = { _ in }
    private var centerDelegate: NotificationCenterDelegate?
    private var observations: Set<AnyCancellable> = []
    private var isSignedIn = false
    private var running: Task<Void, Never>?
    private var runsAgain = false
    private var pendingChange: Task<Void, Never>?
    private var pendingPreferences: Task<Void, Never>?

    // MARK: - Init
    init(
        service: any DeviceNotificationService,
        preferences: any AppPreferencesService,
        center: any LocalNotificationCenter,
        defaults: UserDefaults = .standard,
        changeDelay: Duration = .seconds(2),
        now: @escaping @MainActor () -> Date = { Date() }
    ) {
        self.service = service
        self.preferences = preferences
        self.center = center
        self.defaults = defaults
        self.changeDelay = changeDelay
        self.now = now
    }

    // MARK: - Methods
    /// Makes this object the receiver of the notifications the person clicks and starts following what moves the
    /// reminders, for as long as the app runs.
    func start() {
        let delegate = NotificationCenterDelegate { [weak self] payload in
            guard let self, let target = service.target(of: payload) else { return }
            openTarget(target)
        }
        centerDelegate = delegate
        UNUserNotificationCenter.current().delegate = delegate
        let changes = service.dataChanges()
        Task { [weak self] in
            for await _ in changes { self?.dataChanged() }
        }
        let preferenceChanges = preferences.appPreferenceChanges()
        Task { [weak self] in
            for await _ in preferenceChanges { self?.preferencesChanged() }
        }
        NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)
            .merge(with: NotificationCenter.default.publisher(for: .NSSystemClockDidChange))
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.reconcile() } }
            .store(in: &observations)
    }

    func signedIn(as user: SessionUser) {
        isSignedIn = true
        let isAnother = defaults.string(forKey: Self.ownerKey).map { $0 != user.account } ?? false
        defaults.set(user.account, forKey: Self.ownerKey)
        if isAnother { forgetPerson() }
    }

    /// Nobody is signed in: the reminders, the shown notifications and the number go, and so does the device's copy of
    /// the person's preferences.
    func signedOut() async {
        isSignedIn = false
        await forgetPerson().value
    }

    /// Asks for the permission to notify when the person has not been asked, so the reminders that are on by default
    /// reach them.
    func askForPermissionIfUndecided() async {
        guard await center.isUndecided() else { return }
        await requestPermission()
    }

    /// Removes from Notification Center the shown notifications of the space `spaceId`, which the person lost, and no
    /// other.
    func removeDelivered(ofSpace spaceId: String) async {
        let lost = await center.delivered()
            .filter { service.belongs($0.userInfo, toSpace: spaceId) }
            .map(\.identifier)
        if !lost.isEmpty { center.removeDelivered(lost) }
    }

    func requestPermission() async {
        guard await center.requestAuthorization() else { return }
        reconcile()
    }

    /// Brings the reminders and the number in step with what the shared layer plans now.
    func reconcile() {
        guard isSignedIn else { return }
        guard running == nil else { return runsAgain = true }
        running = Task {
            repeat {
                runsAgain = false
                await reconcileOnce()
            } while runsAgain && !Task.isCancelled
            if !Task.isCancelled { running = nil }
        }
    }
}

// MARK: - Private
private extension MacNotifications {

    /// Stops the run in progress and answers it, to wait for its end.
    func stop() -> Task<Void, Never>? {
        pendingChange?.cancel()
        pendingPreferences?.cancel()
        runsAgain = false
        defer { running = nil }
        running?.cancel()
        return running
    }

    /// Removes what the person before left, once the run in progress, which is theirs, ended. It counts as a run
    /// itself, so nothing is planned meanwhile; whoever is signed in at its end gets their plan.
    @discardableResult
    func forgetPerson() -> Task<Void, Never> {
        let ended = stop()
        let removal = Task {
            await ended?.value
            await removeEverything()
            // Another person came or left meanwhile, and their removal waits for this one.
            guard !Task.isCancelled else { return }
            running = nil
            if isSignedIn { reconcile() } else { defaults.removeObject(forKey: Self.ownerKey) }
        }
        running = removal
        return removal
    }

    func removeEverything() async {
        center.removePending(await scheduledReminders().map(\.identifier))
        center.removeAllDelivered()
        await center.setBadge(0)
        await preferences.forgetAppPreferences()
    }

    func reconcileOnce() async {
        await preferences.syncAppPreferences()
        guard await center.isAuthorized(), !Task.isCancelled else { return }
        let start = now()
        // A plan that could not be read keeps the reminders the device holds.
        if let reminders = await service.reminders(from: start), !Task.isCancelled {
            let planned = reminders.filter { $0.fireAt > start }.map(notification)
            let held = await scheduledReminders()
            let stale = held.filter { !planned.contains($0) }.map(\.identifier)
            if !stale.isEmpty { center.removePending(stale) }
            for reminder in planned where !held.contains(reminder) { await center.schedule(reminder) }
        }
        if let badge = await service.badge(), !Task.isCancelled { await center.setBadge(badge) }
    }

    func scheduledReminders() async -> [LocalNotification] {
        await center.pending().filter { $0.identifier.hasPrefix(Self.reminderPrefix) }
    }

    /// Its date is whole seconds, as the system's trigger holds it, so a reminder already scheduled compares equal to
    /// the one planned.
    func notification(for reminder: DeviceReminder) -> LocalNotification {
        let sameDay = Calendar.current.isDate(reminder.startsAt, inSameDayAs: reminder.fireAt)
        let time = reminder.startsAt.formatted(date: sameDay ? .omitted : .abbreviated, time: .shortened)
        let (title, format) = switch reminder.kind {
        case .event: (reminder.title, String(localized: "reminder.event.body"))
        case .task: (reminder.title, String(localized: "reminder.task.body"))
        case .bedtime: (String(localized: "reminder.bedtime.title"), String(localized: "reminder.bedtime.body"))
        }
        return LocalNotification(
            identifier: Self.reminderPrefix + reminder.identifier,
            title: title,
            body: String(format: format, locale: .current, time),
            userInfo: service.userInfo(of: reminder),
            date: Date(timeIntervalSince1970: reminder.fireAt.timeIntervalSince1970.rounded(.down))
        )
    }

    func dataChanged() {
        pendingChange?.cancel()
        pendingChange = Task { [weak self, changeDelay] in
            guard (try? await Task.sleep(for: changeDelay)) != nil else { return }
            self?.reconcile()
        }
    }

    /// Writes the preferences the person changed on this device, once for a run of changes.
    func preferencesChanged() {
        guard isSignedIn else { return }
        pendingPreferences?.cancel()
        pendingPreferences = Task { [weak self, changeDelay] in
            guard (try? await Task.sleep(for: changeDelay)) != nil else { return }
            await self?.preferences.syncAppPreferences()
        }
    }
}
