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
///
/// Everything it schedules belongs to the person who is signed in. When the session ends, `signedOut()` removes it all
/// and, until a signed-in scene reports a person with `signedIn(as:)`, no reconcile runs; a person who signs in as
/// someone else than the device's last owner (the removal was missed, for example because the app was quit during it)
/// gets the removal first. A reconcile always waits for a removal that is in progress.
@MainActor
final class AppNotifications {

    // MARK: - Shared
    /// The one instance of the process: the app delegate hands it what the system delivers, and every scene's
    /// composition reaches it.
    static let shared = AppNotifications(shared: SharedDeviceNotifications())

    /// The prefix of the identifiers of the reminders this class schedules, so a new plan replaces only them.
    static let reminderPrefix = "reminder."

    // MARK: - Dependencies
    let service: any DeviceNotificationService
    private let alarms: any SleepAlarmService
    private let taskAlarms: any TaskAlarmService
    private let preferences: any AppPreferencesService
    let center: any LocalNotificationCenter
    /// The device's copy of the Sleep Focus switch, which the alarm's Stop button reads without a connection.
    private let modeOff: SleepModeOff
    /// The wake missions and the sleep alarm sync of the device, which this owner gives to every scene.
    let deviceServices: DeviceServices
    private let environment: PushEnvironment
    let now: @MainActor () -> Date
    /// Where the device remembers whose data its notifications and alarms are.
    private let defaults: UserDefaults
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
    /// Whether nobody is signed in, as far as this process has seen: from `signedOut()` until a scene reports a person.
    /// While it is set nothing is read, planned or scheduled.
    private(set) var isSignedOut = false
    /// The newest sign-in a scene reported (`SessionUser.signIn`), nil while nobody is signed in.
    private var signIn: String?
    /// The sign-ins that ended or were replaced by a newer one. A scene can go on showing one until the server refuses
    /// a call of it, and what it reports of it counts for nothing.
    private var endedSignIns: Set<String> = []
    /// The removal of what the person who signed out left on the device, while it runs. It belongs to this object, not
    /// to the screen that asked for it, so leaving that screen does not cancel it.
    private var removal: Task<Void, Never>?
    /// Tells a run from the ones that came before it, so an ended run does not forget the one that replaced it.
    private var runGeneration = 0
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
        defaults: UserDefaults = .standard,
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
        self.defaults = defaults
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
        // Nobody is signed in: there is nothing to plan, and a registration asked for now would be taken for the next
        // person's.
        guard !isSignedOut else { return Task { false } }
        if let running {
            runsAgain = true
            return running
        }
        // A request made before the run's first pass starts counts as one made during the run: it runs once more.
        runsAgain = false
        runGeneration += 1
        let generation = runGeneration
        let run = Task { @MainActor in
            // What a person who signed out left is removed before anything is planned for the next one.
            await self.removal?.value
            var planned = false
            var again: Bool
            repeat {
                planned = await self.reconcileOnce()
                // A run that was cancelled belongs to a session that ended; the flags are the next run's.
                if Task.isCancelled { return planned }
                again = self.runsAgain
                self.runsAgain = false
            } while again
            if self.runGeneration == generation { self.running = nil }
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

    /// Nobody is signed in: the reminders, the delivered notifications, the number and the sleep and task alarms of the
    /// person who was are removed, and so is the device's copy of their preferences and of their Sleep Focus switch;
    /// a notification they tapped no longer leads anywhere. Answers when the removal ended. It runs to its end even
    /// when the caller is cancelled, as the screen that asked for it is when someone signs in at once, and a caller
    /// that comes while it runs, or after it, waits for the same one.
    ///
    /// `ended` is the sign-in whose tabs the caller showed, nil when it showed none. When the newest sign-in a scene
    /// reported is another one, what the device holds is that one's, and nothing is removed.
    func signedOut(of ended: String? = nil) async {
        if let ended { endedSignIns.insert(ended) }
        if let signIn, signIn != ended { return }
        if !isSignedOut {
            isSignedOut = true
            signIn = nil
            // Nobody owns what the device holds now, and whoever signs in next starts clean.
            owner = nil
            // A removal already in progress, for a person who was replaced, removes it all.
            if removal == nil { beginRemoval() } else { forgetPerson() }
        }
        await removal?.value
    }

    /// A scene shows the tabs of `account`, whose notifications and alarms this device now holds. Whoever signed out
    /// before is forgotten; a device that still holds another person's (`signedOut()` never ran to its end) has them
    /// removed before this person's are planned. `signIn` names the sign-in; a report of one that ended or was
    /// replaced changes nothing. Call it before `reconcile()`.
    func signedIn(as account: String, signIn: String? = nil) {
        if let signIn, endedSignIns.contains(signIn) { return }
        if let replaced = self.signIn, replaced != signIn { endedSignIns.insert(replaced) }
        self.signIn = signIn
        if isSignedOut {
            isSignedOut = false
            askedForToken = false
        }
        if let held = owner, held != account, removal == nil {
            beginRemoval()
        }
        owner = account
    }

    /// The identity of the person `user` is, as the device tells their notifications apart from another person's.
    nonisolated static func account(of user: SessionUser) -> String {
        "\(user.serverUrl)|\(user.email.lowercased())"
    }

    /// APNs refused to issue a token, so the next reconcile asks again instead of waiting for one that never arrives.
    func didFailToRegister() {
        askedForToken = false
    }

    /// APNs issued `deviceToken` for this device. When the upload fails, the next reconcile asks for the token again.
    func didRegister(deviceToken: Data) async {
        let registered = await service.register(deviceToken: deviceToken, environment: environment)
        if !registered { askedForToken = false }
    }

    /// A silent push arrived; answers whether it brought new data.
    func didReceiveRemoteNotification(_ payload: [String: String]) async -> Bool {
        guard !isSignedOut else { return false }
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

// MARK: - Private
private extension AppNotifications {

    /// The person the notifications and alarms the device holds belong to, kept across launches; nil when it holds
    /// none.
    var owner: String? {
        get { defaults.string(forKey: Self.ownerKey) }
        set { defaults.set(newValue, forKey: Self.ownerKey) }
    }

    static var ownerKey: String { "cz.alldots.notifications.owner" }

    /// Forgets what the notifications keep in memory of the person who is gone and stops the run in progress, which
    /// belongs to their session; answers it, for the removal to wait for it, so it cannot schedule anything after the
    /// removal.
    @discardableResult
    func forgetPerson() -> Task<Bool, Never>? {
        pendingChange?.cancel()
        pendingPreferences?.cancel()
        pendingTarget = nil
        modeOff.reset()
        askedForToken = false
        runsAgain = false
        let ended = running
        running = nil
        ended?.cancel()
        return ended
    }

    /// Starts the removal of what the person who is gone scheduled on the device.
    func beginRemoval() {
        let ended = forgetPerson()
        removal = Task { @MainActor in
            _ = await ended?.value
            let held = await self.scheduledReminders() + self.scheduledTriggers()
            self.center.removePending(held.map(\.identifier))
            self.center.removeAllDelivered()
            await self.center.setBadge(0)
            await self.alarms.removeSleepAlarms()
            await self.taskAlarms.removeTaskAlarms()
            await self.preferences.forgetAppPreferences()
            self.removal = nil
        }
    }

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
}
