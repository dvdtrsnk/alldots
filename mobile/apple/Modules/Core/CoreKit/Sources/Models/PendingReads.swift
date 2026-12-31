import Combine
import Foundation

/// The files picked for a message and still being read. The message waits for them, and they are dropped with the chat
/// that asked: a read is cancelled once this object goes away, so it must check `Task.isCancelled` before it hands its
/// files on.
@MainActor
public final class PendingReads: ObservableObject {

    // MARK: - Published Properties
    @Published public private(set) var isReading = false

    // MARK: - Properties
    private var tasks: [UUID: Task<Void, Never>] = [:]
    /// Whether one of the reads that overlap now has reported a failure.
    private var hasFailure = false

    // MARK: - Init
    public init() {}

    deinit {
        for task in tasks.values { task.cancel() }
    }

    // MARK: - Methods
    public func start(_ read: @escaping @MainActor () async -> Void) {
        let id = UUID()
        isReading = true
        tasks[id] = Task { [weak self] in
            await read()
            self?.finish(id)
        }
    }

    /// Whether a failure is to be shown after a read that `failed` or not: reads that overlap may finish in any
    /// order, so none of them takes away the failure of another.
    public func report(failure failed: Bool) -> Bool {
        guard !tasks.isEmpty else { return failed }
        hasFailure = hasFailure || failed
        return hasFailure
    }

    private func finish(_ id: UUID) {
        tasks[id] = nil
        isReading = !tasks.isEmpty
        if tasks.isEmpty { hasFailure = false }
    }
}
