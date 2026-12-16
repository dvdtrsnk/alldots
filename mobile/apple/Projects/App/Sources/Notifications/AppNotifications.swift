import Combine
import CoreKit
import Foundation
import SleepFeature
import UserNotifications

/// The notification centre of the process: the permission, this device's push registration, the reminders it schedules
/// itself, the number on its icon, the system alarms of the sleep plan and of the tasks that ring as an alarm, and the
/// notification the person tapped, which the first signed-in scene opens. What each step reads, which reminders and
/// alarms there are and where a tap leads is decided by the shared `DeviceNotificationService`, `SleepAlarmService` and
/// `TaskAlarmService`, which plan from the data the device keeps offline; this class only carries it to the system. A
/// task reminder whose alarm the device holds is not also scheduled as a notification.
///
/// `reconcile()` brings all of it in step at once. It runs when a signed-in scene shows or becomes active, a short
/// while after the kept data may have changed, when the device's clock or time zone changes, when a silent push asks,
/// from the background refresh task and from the Shortcuts actions. Runs never overlap: a request while one runs makes
/// it run once more.
@MainActor
final class AppNotifications {

    // MARK: - Shared
    /// The one instance of the process: the app delegate hands it what the system delivers, and every scene's
    /// composition reaches it.
    static let shared = AppNotifications(shared: SharedDeviceNotifications())

    /// The prefix of the identifiers of the reminders this class schedules, so a new plan replaces only them.
    static let reminderPrefix = "reminder."

    // MARK: - Dependencies
    private let service: any DeviceNotificationService
    private let alarms: any SleepAlarmService
    private let taskAlarms: any TaskAlarmService
    private let preferences: any AppPreferencesService
    private let center: any LocalNotificationCenter
    /// The device's copy of the Sleep Focus switch, which the alarm's Stop button reads without a connection.
    private let modeOff: SleepModeOff
    /// The wake missions and the sleep alarm sync of the device, which this owner gives to every scene.
    let deviceServices: DeviceServices
    private let environment: PushEnvironment
    private let now: @MainActor () -> Date
    /// How long a change of the kept data waits for the next before the reminders follow, so a burst of writes or
    /// frames plans once.
    private let changeDelay: Duration
    /// Keeps the process running until a reconcile started from the background ends (`BackgroundActivity`).
    private let keepRunning: @MainActor (Task<Bool, Never>) -> Void
    /// Asks APNs for this device's token, which arrives through `didRegister(deviceToken:)`. Nil where the app
    /// registers for no remote notifications (macOS).
    var registerForRemoteNotifications: (@MainActor () -> Void)?
    /// The system's notification center holds its delegate weakly.
    private var centerDelegate: NotificationCenterDelegate?
    #if os(iOS)
    /// The background task that reconciles while the app is not running.
    private(set) lazy var refreshTask = NotificationRefreshTask(
        scheduler: NotificationRefreshTask.systemScheduler,
        reconcile: { [weak self] in self?.reconcile() }
    )
    #endif

    // MARK: - State
    /// Where the last tapped notification leads, until a scene takes it.
    private(set) var pendingTarget: NotificationTarget?
    /// Sends when a tapped notification's target waits, and once to each new subscriber, which then takes it.
    let targetArrivals = CurrentValueSubject<Void, Never>(())
    /// The run of `reconcile()` in progress.
    private var running: Task<Bool, Never>?
    /// Whether `reconcile()` was asked for while `running` ran, so it runs once more.
    private var runsAgain = false
    /// Whether this process asked APNs for the device's token since someone signed in and the upload was not refused.
    private var askedForToken = false
    /// What listens for changes of the kept data and of the device's clock, once `watchForChanges()` started it.
    private var watchers: [Task<Void, Never>] = []
    private var clockChanges: AnyCancellable?
    /// The wait after the last change of the kept data.
    private var pendingChange: Task<Void, Never>?
    /// The wait after the last change of the preferences the device holds.
    private var pendingPreferences: Task<Void, Never>?

    // MARK: - Init
    init(
        service: any DeviceNotificationService,
        alarms: any SleepAlarmService,
        taskAlarms: any TaskAlarmService,
        preferences: any AppPreferencesService,
        center: any LocalNotificationCenter,
        environment: PushEnvironment,
        deviceServices: DeviceServices,
        modeOff: SleepModeOff = .standard,
        changeDelay: Duration = .seconds(2),
        keepRunning: @escaping @MainActor (Task<Bool, Never>) -> Void = {
            BackgroundActivity.keepRunning(until: $0, reason: "Reconcile notifications")
        },
        now: @escaping @MainActor () -> Date = { Date() }
    ) {
        self.deviceServices = deviceServices
        self.service = service
        self.alarms = alarms
        self.taskAlarms = taskAlarms
        self.preferences = preferences
        self.center = center
        self.environment = environment
        self.modeOff = modeOff
        self.changeDelay = changeDelay
        self.keepRunning = keepRunning
        self.now = now
    }

    isolated deinit {
        watchers.forEach { $0.cancel() }
        pendingChange?.cancel()
        pendingPreferences?.cancel()
    }

    // MARK: - Methods
    /// Makes this instance the receiver of the notifications the person taps and starts following the changes that
    /// move the reminders.
    func start() {
        let delegate = NotificationCenterDelegate { [weak self] payload in self?.didOpen(payload) }
        centerDelegate = delegate
        UNUserNotificationCenter.current().delegate = delegate
        watchForChanges()
    }

    /// Reconciles a short while after each change of the kept data, and at once when the device's clock or time zone
    /// changes, since the reminders' wall-clock times then fall on other moments.
    func watchForChanges() {
        guard watchers.isEmpty else { return }
        let changes = service.dataChanges()
        watchers.append(Task { [weak self] in
            for await _ in changes { self?.dataChanged() }
        })
        let preferenceChanges = preferences.appPreferenceChanges()
        watchers.append(Task { [weak self] in
            for await _ in preferenceChanges { self?.preferencesChanged() }
        })
        let center = NotificationCenter.default
        clockChanges = center.publisher(for: .NSSystemTimeZoneDidChange)
            .merge(with: center.publisher(for: .NSSystemClockDidChange))
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                MainActor.assumeIsolated { _ = self?.reconcile() }
            }
    }

    /// Asks for the permission to notify (the system asks the person only once) and, once allowed, reconciles.
    func requestPermission() async {
        guard await center.requestAuthorization() else { return }
        _ = await reconcile().value
    }

    /// Asks for the permission to notify when the person has not been asked yet, so the reminders their settings turn
    /// on by default reach them without a switch being turned on first.
    func askForPermissionIfUndecided() async {
        guard await center.isUndecided() else { return }
        await requestPermission()
    }

    /// Brings the device in step with what the shared layer plans: first the alarms of the tasks that ring as an alarm,
    /// then, when notifications are allowed, registers this device once per sign-in, schedules the reminders that do
    /// not ring as an alarm and sets the icon's number; in any case keeps the sleep alarms in step. The alarms depend
    /// on the permission for alarms instead; a task whose alarm the device refused reminds by its notification. While a
    /// run is in progress, it runs once more after it and answers that run. The task answers whether the reminders were
    /// planned; a plan that could not be read keeps the reminders the device holds.
    @discardableResult
    func reconcile() -> Task<Bool, Never> {
        if let running {
            runsAgain = true
            return running
        }
        // A request made before the run's first pass starts counts as one made during the run: it runs once more.
        runsAgain = false
        let run = Task { @MainActor in
            var planned: Bool
            var again: Bool
            repeat {
                planned = await self.reconcileOnce()
                again = self.runsAgain
                self.runsAgain = false
            } while again
            self.running = nil
            return planned
        }
        running = run
        return run
    }

    /// Reconciles for a caller the system may suspend right after it (a Shortcuts action): the process asks to keep
    /// running until the reconcile ends, so it finishes in the background instead of at the app's next run.
    @discardableResult
    func reconcileInBackground() -> Task<Bool, Never> {
        let run = reconcile()
        keepRunning(run)
        return run
    }

    /// Reconciles in the background and waits for it at most `limit`, as a Shortcuts action that must answer does;
    /// the run goes on after the wait ends.
    func reconcile(within limit: Duration) async {
        await Self.wait(for: reconcileInBackground(), atMost: limit)
    }

    /// Waits for `run` at most `limit`; `run` goes on after the wait ends.
    static func wait(for run: Task<Bool, Never>, atMost limit: Duration) async {
        let (ended, end) = AsyncStream<Void>.makeStream()
        let waiter = Task {
            _ = await run.value
            end.finish()
        }
        let deadline = Task {
            try? await Task.sleep(for: limit)
            end.finish()
        }
        for await _ in ended {}
        waiter.cancel()
        deadline.cancel()
    }

    /// Nobody is signed in: the reminders, the delivered notifications, the number and the sleep and task alarms of the
    /// person who was are removed.
    func signedOut() async {
        askedForToken = false
        let held = await scheduledReminders() + scheduledTriggers()
        center.removePending(held.map(\.identifier))
        center.removeAllDelivered()
        await center.setBadge(0)
        await alarms.removeSleepAlarms()
        await taskAlarms.removeTaskAlarms()
        await preferences.forgetAppPreferences()
    }

    /// APNs issued `deviceToken` for this device. When the upload fails, the next reconcile asks for the token again.
    func didRegister(deviceToken: Data) async {
        let registered = await service.register(deviceToken: deviceToken, environment: environment)
        if !registered { askedForToken = false }
    }

    /// A silent push arrived; answers whether it brought new data.
    func didReceiveRemoteNotification(_ payload: [String: String]) async -> Bool {
        switch service.resync(of: payload) {
        case .reminders: return await reconcile().value
        case .sleepAlarms: return await alarms.syncSleepAlarms() == .synced
        case nil: return false
        }
    }

    /// The person tapped a notification with `payload`.
    func didOpen(_ payload: [String: String]) {
        guard let target = service.target(of: payload) else { return }
        pendingTarget = target
        targetArrivals.send(())
    }

    /// Hands the tapped notification's target to one scene; the next scene that asks gets nil.
    func takeTarget() -> NotificationTarget? {
        defer { pendingTarget = nil }
        return pendingTarget
    }
}

// MARK: - Build
extension AppNotifications {

    /// The notifications of the process over the shared layer, which serves as the notification service and as the
    /// sleep and task alarm services, and over the system's notification center.
    convenience init(shared: SharedDeviceNotifications) {
        self.init(
            service: shared,
            alarms: shared,
            taskAlarms: shared,
            preferences: shared,
            center: SystemNotificationCenter(),
            environment: AppNotifications.buildEnvironment(),
            deviceServices: shared.deviceServices
        )
    }

    /// Debug builds get their tokens from the APNs sandbox, Release builds from production, as the build's Info.plist
    /// says under `AlldotsApnsEnvironment`.
    nonisolated static func buildEnvironment(bundle: Bundle = .main) -> PushEnvironment {
        let value = bundle.object(forInfoDictionaryKey: "AlldotsApnsEnvironment") as? String
        return value.flatMap(PushEnvironment.init(rawValue:)) ?? .production
    }
}

// MARK: - Private
private extension AppNotifications {

    func reconcileOnce() async -> Bool {
        var planned = false
        await preferences.syncAppPreferences()
        let ringing = await taskAlarms.syncTaskAlarms()?.ringing ?? []
        let schedule = await service.sleepSchedule(from: now())
        // A schedule that cannot be read leaves `modeOff` as the last schedule read set it, whatever the preferences
        // sync above did; the alarm reads it without a connection.
        if let schedule, modeOff.isEnabled != schedule.turnsOffSleepFocus {
            modeOff.isEnabled = schedule.turnsOffSleepFocus
        }
        if await center.isAuthorized() {
            if !askedForToken {
                askedForToken = true
                registerForRemoteNotifications?()
            }
            planned = await resyncReminders(except: ringing)
            if let schedule { await resyncTriggers(of: schedule) }
            await updateBadge()
        }
        await alarms.syncSleepAlarms()
        return planned
    }

    /// Writes the preferences the person changed on this device a short while after their last change, so a pinch or a
    /// drag writes once.
    func preferencesChanged() {
        pendingPreferences?.cancel()
        let delay = changeDelay
        pendingPreferences = Task { [weak self] in
            guard (try? await Task.sleep(for: delay)) != nil else { return }
            await self?.preferences.syncAppPreferences()
        }
    }

    func dataChanged() {
        pendingChange?.cancel()
        let delay = changeDelay
        pendingChange = Task { [weak self] in
            guard (try? await Task.sleep(for: delay)) != nil else { return }
            self?.reconcile()
        }
    }

    /// Schedules the reminders planned now that the device does not hold yet and removes the ones it holds that are
    /// no longer planned or have changed; keeps them all when the plan could not be read. A reminder in `ringing` rings
    /// as an alarm, so it is not scheduled as a notification too.
    func resyncReminders(except ringing: Set<String>) async -> Bool {
        let start = now()
        guard let reminders = await service.reminders(from: start) else { return false }
        let planned = reminders
            .filter { $0.fireAt > start && !ringing.contains($0.identifier) }
            .map(notification(for:))
        let held = await scheduledReminders()
        let stale = held.filter { !planned.contains($0) }.map(\.identifier)
        if !stale.isEmpty { center.removePending(stale) }
        for notification in planned where !held.contains(notification) {
            await center.schedule(notification)
        }
        return true
    }

    /// Posts a notification for each night of each shortcut trigger the person set up, so an Apple Shortcut with a
    /// Notification trigger can react to its code. The triggers, the nights and the nights' skips come from the
    /// server's data in `schedule`; the notifications it holds are kept when that could not be read.
    func resyncTriggers(of schedule: SleepSchedule) async {
        let planned = SleepTriggerPlan.fires(of: schedule.triggers, for: schedule.moments, after: now()).map { fire in
            LocalNotification(
                identifier: fire.identifier,
                title: SleepTriggerText.notificationTitle,
                body: SleepTriggerText.body(of: fire.trigger),
                userInfo: [:],
                date: fire.date
            )
        }
        let held = await scheduledTriggers()
        let stale = held.filter { !planned.contains($0) }.map(\.identifier)
        if !stale.isEmpty { center.removePending(stale) }
        for notification in planned where !held.contains(notification) {
            await center.schedule(notification)
        }
    }

    func scheduledTriggers() async -> [LocalNotification] {
        await center.pending().filter { $0.identifier.hasPrefix(SleepTriggerPlan.identifierPrefix) }
    }

    func updateBadge() async {
        guard let badge = await service.badge() else { return }
        await center.setBadge(badge)
    }

    func scheduledReminders() async -> [LocalNotification] {
        await center.pending().filter { $0.identifier.hasPrefix(Self.reminderPrefix) }
    }

    /// Its date is whole seconds, as the system's calendar trigger holds it, so a reminder the device already holds
    /// compares equal to the one planned and is not scheduled again.
    func notification(for reminder: DeviceReminder) -> LocalNotification {
        let sameDay = Calendar.current.isDate(reminder.startsAt, inSameDayAs: reminder.fireAt)
        let time = reminder.startsAt.formatted(date: sameDay ? .omitted : .abbreviated, time: .shortened)
        let (title, key): (String, String.LocalizationValue) = switch reminder.kind {
        case .event: (reminder.title, "reminder.event.body")
        case .task: (reminder.title, "reminder.task.body")
        case .bedtime: (String(localized: "reminder.bedtime.title"), "reminder.bedtime.body")
        }
        return LocalNotification(
            identifier: Self.reminderPrefix + reminder.identifier,
            title: title,
            body: String(format: String(localized: key), locale: .current, time),
            userInfo: service.userInfo(of: reminder),
            date: Date(timeIntervalSince1970: reminder.fireAt.timeIntervalSince1970.rounded(.down))
        )
    }
}
