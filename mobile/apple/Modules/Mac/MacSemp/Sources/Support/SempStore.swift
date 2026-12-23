import CoreKit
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

// MARK: - Decisions
extension [SempApprovalItem] {

    /// Whether the decision on `id` has not reached the server yet. A list that does not have the request, as that of
    /// the other tab, tells nothing about it, so the decision may still be on its way.
    func isSendingDecision(on id: String) -> Bool {
        first { $0.id == id }?.isSendingDecision ?? true
    }
}

// MARK: - Fixes
extension ScreenStore where State == SempStatusState, Action == SempStatusAction {

    /// Fixes the problem `id` and keeps the store until it is fixed, when the list has it no more, or could not be.
    func fix(_ id: String) {
        write(.fix(issueId: id)) { state in state.issues.contains { $0.id == id && $0.busy } }
    }
}
