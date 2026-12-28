import Foundation

// MARK: - Waiting
extension AppNotifications {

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
}
