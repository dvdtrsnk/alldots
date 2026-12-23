import MacKit

// MARK: - Writing
extension ScreenStore {

    /// Sends `action`, which writes, so that a page closed right after does not cancel it. The store is kept until
    /// `isWriting` ends, and for as long as one request may take where the state does not tell that.
    func write(
        _ action: Action,
        atMost limit: Duration = .seconds(30),
        while isWriting: @escaping @MainActor (State) -> Bool = { _ in true }
    ) {
        let end = ContinuousClock.now + limit
        send(action) { ContinuousClock.now < end && isWriting($0) }
    }
}
