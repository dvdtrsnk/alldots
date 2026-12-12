#if os(iOS)
import BackgroundTasks

/// A background task the system runs, as `CaptureBackgroundTasks` and `NotificationRefreshTask` handle it: each hands
/// the task an expiration handler and completes it once. `BGTask` is the production one; tests pass a double, since the
/// system creates every `BGTask`.
protocol SystemBackgroundTask: AnyObject {

    /// Called by the system, on a queue of its choice, when the task's time is up.
    var expirationHandler: (() -> Void)? { get set }

    func setTaskCompleted(success: Bool)
}

/// Where the background tasks of the app submit their requests: `BGTaskScheduler` in production, a double in tests.
protocol SystemTaskScheduler: AnyObject {

    /// Submits `taskRequest`, replacing a request with its identifier that has not run yet.
    func submit(_ taskRequest: BGTaskRequest) throws
}

// MARK: - Protocol conformance
extension BGTask: SystemBackgroundTask {}

extension BGTaskScheduler: SystemTaskScheduler {}

// MARK: - Completion
/// Completes a background task once: the first of its work and its expiration handler to finish completes it, and every
/// later call does nothing.
@MainActor
final class TaskCompletion {

    // MARK: - Dependencies
    private var task: (any SystemBackgroundTask)?

    // MARK: - Init
    init(_ task: any SystemBackgroundTask) {
        self.task = task
    }

    // MARK: - Methods
    func complete(success: Bool) {
        guard let task else { return }
        self.task = nil
        task.setTaskCompleted(success: success)
    }
}
#endif
