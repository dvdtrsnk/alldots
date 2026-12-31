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
    private var last: Task<Void, Never>?

    // MARK: - Init
    public init() {}

    deinit {
        for task in tasks.values { task.cancel() }
    }

    // MARK: - Methods
    /// Runs `read` once those started before it are done, so their files and failures arrive in the order asked for.
    public func start(_ read: @escaping @MainActor () async -> Void) {
        let id = UUID()
        isReading = true
        let previous = last
        let task = Task { [weak self] in
            await previous?.value
            await read()
            self?.finish(id)
        }
        tasks[id] = task
        last = task
    }

    private func finish(_ id: UUID) {
        tasks[id] = nil
        isReading = !tasks.isEmpty
        if tasks.isEmpty { last = nil }
    }
}
