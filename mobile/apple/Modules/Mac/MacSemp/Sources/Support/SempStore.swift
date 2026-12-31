import CoreKit
import MacKit

// MARK: - Writing
extension ScreenStore {

    /// Sends `action`, which writes, so that a page closed right after does not cancel it. The store is kept until
    /// `isWriting` is false. While it is nil, because the state does not tell, `limit` ends the wait: the time one
    /// request may take.
    func write(
        _ action: Action,
        atMost limit: Duration = .seconds(30),
        while isWriting: @escaping @MainActor (State) -> Bool? = { _ in nil }
    ) {
        let end = ContinuousClock.now + limit
        send(action) { isWriting($0) ?? (ContinuousClock.now < end) }
    }
}

// MARK: - Decisions
extension [SempApprovalItem] {

    /// Whether the decision on `id` has not reached the server yet; nil when the list does not have the request, as
    /// that of the other tab, and so does not tell.
    func isSendingDecision(on id: String) -> Bool? { first { $0.id == id }?.isSendingDecision }
}

// MARK: - Undo
extension ScreenStore where State == SempThreadState, Action == SempThreadAction {

    /// Takes back the reply `messageId`; a page closed meanwhile is kept until the reply says that it is over.
    func revert(_ messageId: String) {
        write(.revert(messageId: messageId)) { state in
            state.entries.first { $0.id == messageId }?.undo?.phase == .undoing
        }
    }
}

// MARK: - Fixes
extension ScreenStore where State == SempStatusState, Action == SempStatusAction {

    /// Fixes the problem `id` and keeps the store until it is fixed, when the list has it no more, or could not be.
    func fix(_ id: String) {
        write(.fix(issueId: id)) { state in state.issues.contains { $0.id == id && $0.busy } }
    }
}
