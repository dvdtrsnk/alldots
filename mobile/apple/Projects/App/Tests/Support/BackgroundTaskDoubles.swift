#if os(iOS)
import BackgroundTasks

@testable import Alldots

/// The system's scheduler: records every request submitted and refuses those whose identifier is in `refuses`.
final class SchedulerDouble: SystemTaskScheduler {

    // MARK: - Properties
    private(set) var requests: [BGTaskRequest] = []
    var refuses: Set<String> = []

    // MARK: - Methods
    func submit(_ taskRequest: BGTaskRequest) throws {
        requests.append(taskRequest)
        if refuses.contains(taskRequest.identifier) { throw BGTaskScheduler.Error(.unavailable) }
    }
}

/// A task the system runs: keeps the expiration handler it is given and records each completion.
final class TaskDouble: SystemBackgroundTask {

    // MARK: - Properties
    var expirationHandler: (() -> Void)?
    private(set) var completions: [Bool] = []

    // MARK: - Methods
    func setTaskCompleted(success: Bool) {
        completions.append(success)
    }
}
#endif
