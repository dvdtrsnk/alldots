import Combine
import CoreKit

/// What the person writes into the Inbox and has not sent: the capture with its file, and changed texts of captured
/// items. It is apart from the page, so that the next Inbox goes on with what was written when the page closed.
///
/// It also sends the changes of captured items, one after the other: the shared layer ignores a change of an item whose
/// last one is on its way, and tells of a refusal only until the next change begins.
@MainActor
final class InboxWriting: ObservableObject {

    // MARK: - Change
    private struct Change {

        let itemId: String
        let action: InboxCaptureAction
        /// The typed text a refusal gives back as a draft.
        let text: String?
    }

    // MARK: - Dependencies
    let capture: InboxCaptureStore
    let draft = InboxCaptureDraft()

    // MARK: - Published Properties
    /// The changes that did not end yet; the first one is on its way.
    @Published private var changes: [Change] = []
    /// Why a change was refused, until the person read it.
    @Published var changeFailure: Failed?

    // MARK: - Properties
    /// The texts of captured items that were changed and neither saved nor given up, by the item's id.
    var sourceDrafts: [String: String] = [:]
    private var sending: Task<Void, Never>?

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        capture = InboxCaptureStore(models.makeInboxCapture())
    }

    // MARK: - Reading
    var isEmpty: Bool { sourceDrafts.isEmpty && draft.isEmpty(with: capture.currentState.attachment) }

    /// Whether a capture or a change of a captured item is on its way.
    var isSending: Bool {
        capture.currentState.sending || !capture.currentState.changing.isEmpty || !changes.isEmpty
    }

    /// Whether a change of the item is on its way or waits for its turn.
    func isChanging(_ itemId: String) -> Bool {
        capture.currentState.changing.contains(itemId) || changes.contains { $0.itemId == itemId }
    }

    // MARK: - Changing
    /// Saves `text` as the one of the captured item. A text the server refuses is a draft again.
    func save(_ text: String, of itemId: String) {
        change(itemId, with: .editText(itemId: itemId, text: text), restoring: text)
    }

    /// Deletes the captured item. What was typed for it and not saved goes with it, unless the server refuses.
    func delete(_ itemId: String) {
        change(itemId, with: .deleteItem(itemId: itemId), restoring: sourceDrafts.removeValue(forKey: itemId))
    }

    /// Attaches `file` to the captured item.
    func attach(_ file: CaptureFile, to itemId: String) {
        change(itemId, with: .attachToItem(
            itemId: itemId,
            filename: file.filename,
            mimeType: file.mimeType,
            base64: file.base64,
            source: file.source
        ))
    }

    /// Sends `action`, which changes the captured item, after the changes asked for before it.
    func change(_ itemId: String, with action: InboxCaptureAction, restoring text: String? = nil) {
        let change = Change(itemId: itemId, action: action, text: text)
        changes.append(change)
        if changes.count == 1 { begin(change) }
    }

    /// Gives up the changes that wait: the session they belong to ended.
    func stop() {
        sending?.cancel()
        changes = []
    }

    // MARK: - Private
    private func begin(_ change: Change) {
        // The shared layer has marked the item as changing by the time this returns, so the wait does not end early.
        capture.send(change.action)
        sending = Task {
            await capture.wait { $0.changing.contains(change.itemId) }
            if !Task.isCancelled { end(change) }
        }
    }

    private func end(_ change: Change) {
        if let failure = capture.currentState.changeFailure {
            changeFailure = failure
            if let text = change.text, sourceDrafts[change.itemId] == nil { sourceDrafts[change.itemId] = text }
        }
        changes.removeFirst()
        if let next = changes.first { begin(next) }
    }
}
