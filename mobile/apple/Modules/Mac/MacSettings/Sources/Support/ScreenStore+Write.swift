import MacKit

// MARK: - Write
extension ScreenStore {

    /// Sends an action that writes. The store closes its model with the page, which would end a request under way, and
    /// a click in the sidebar can follow a switch at once, so the store lives on until the write had its time.
    func write(_ action: Action) {
        send(action)
        Task {
            try? await Task.sleep(for: .seconds(15))
            withExtendedLifetime(self) {}
        }
    }
}
