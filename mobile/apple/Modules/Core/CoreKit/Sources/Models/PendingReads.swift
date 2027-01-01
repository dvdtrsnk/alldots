import Combine
import Foundation

/// The files picked for a message and still being read. The message waits for them, and they are dropped with the chat
/// that asked: a read is cancelled once this object goes away, so it must check `Task.isCancelled` before it hands its
/// files on.
@MainActor
public final class PendingReads: ObservableObject {

    // MARK: - Published Properties
    @Published public private(set) var isReading = false
    @Published public private(set) var unreadableBar = UnreadableFileBar()

    // MARK: - Properties
    private var tasks: [UUID: Task<Void, Never>] = [:]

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

    /// Runs `read`, which tells whether a file could not be read, and keeps `unreadableBar` by it.
    public func startFileRead(_ read: @escaping @MainActor () async -> Bool) {
        unreadableBar.apply(.readStarted)
        let number = unreadableBar.started
        start { [weak self] in
            let failed = await read()
            self?.unreadableBar.apply(.readEnded(read: number, failed: failed))
        }
    }

    public func closeUnreadableBar() {
        unreadableBar.apply(.closed)
    }

    private func finish(_ id: UUID) {
        tasks[id] = nil
        isReading = !tasks.isEmpty
    }
}
