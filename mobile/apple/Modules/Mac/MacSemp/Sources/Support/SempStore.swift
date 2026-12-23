import MacKit

// MARK: - Writing
extension ScreenStore {

    /// Sends `action`, which writes, so that a page closed right after does not cancel it. The states of Semp do not
    /// tell when each of these writes ends, so the store is kept for as long as one request may take.
    func write(_ action: Action, atMost limit: Duration = .seconds(30)) {
        let end = ContinuousClock.now + limit
        send(action) { _ in ContinuousClock.now < end }
    }
}
