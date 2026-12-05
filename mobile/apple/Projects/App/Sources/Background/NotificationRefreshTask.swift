#if os(iOS)
import BackgroundTasks
import Foundation

/// The app refresh task that reconciles the notifications of the process while the app is not running, so reminders
/// planned from the kept data follow a calendar that changed on another device and the plan reaches past its horizon.
/// It asks to run every few hours; the system picks the actual time and may skip runs. iOS only: macOS has no
/// `BGTaskScheduler` for apps.
@MainActor
final class NotificationRefreshTask {

    // MARK: - Identifiers
    /// Listed in `BGTaskSchedulerPermittedIdentifiers`.
    static let identifier = "cz.alldots.app.notifications.refresh"
    /// How long after a request the task may run at the earliest.
    static let interval: TimeInterval = 4 * 60 * 60

    /// The system's scheduler, where the requests go in production.
    nonisolated static var systemScheduler: any SystemTaskScheduler { BGTaskScheduler.shared }

    // MARK: - Dependencies
    private let scheduler: any SystemTaskScheduler
    /// Starts a reconcile, or nil when its owner is gone.
    private let reconcile: @MainActor () -> Task<Bool, Never>?
    private let now: @MainActor () -> Date

    // MARK: - Init
    init(
        scheduler: any SystemTaskScheduler,
        reconcile: @escaping @MainActor () -> Task<Bool, Never>?,
        now: @escaping @MainActor () -> Date = { Date() }
    ) {
        self.scheduler = scheduler
        self.reconcile = reconcile
        self.now = now
    }

    // MARK: - Methods
    /// Registers the launch handler with the system's scheduler, which requires it before the app finishes launching,
    /// so the app delegate calls it from `application(_:didFinishLaunchingWithOptions:)`; the handler runs on the main
    /// queue.
    func register() {
        let handler: @Sendable (BGTask) -> Void = { [weak self] task in
            // The system calls the handler on the main queue (`using: .main`) and touches the task from no other
            // thread before it, so handing it to the main actor shares it with nobody.
            dispatchPrecondition(condition: .onQueue(.main))
            nonisolated(unsafe) let task = task
            MainActor.assumeIsolated { _ = self?.run(task) }
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.identifier, using: .main, launchHandler: handler)
    }

    /// Asks for the next run `interval` from now, replacing a request that has not run yet. A refusal (background
    /// refresh turned off, a simulator without the scheduler) is not kept: the app reconciles whenever it becomes
    /// active, and the next move to the background asks again.
    func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: Self.identifier)
        request.earliestBeginDate = now().addingTimeInterval(Self.interval)
        try? scheduler.submit(request)
    }

    /// Runs `task`: asks for the next run first, then reconciles and completes the task with whether the reminders were
    /// planned. When the system expires the task first, it completes without success; the reconcile is the process's
    /// and goes on when the app runs again. It completes exactly once; the returned task is the run, which tests await.
    @discardableResult
    func run(_ task: any SystemBackgroundTask) -> Task<Void, Never> {
        schedule()
        let completion = TaskCompletion(task)
        task.expirationHandler = { @Sendable in
            Task { @MainActor in completion.complete(success: false) }
        }
        let reconcile = self.reconcile()
        return Task { @MainActor in
            let planned = await reconcile?.value ?? false
            completion.complete(success: planned)
        }
    }
}
#endif
