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
    /// The captured items whose new files are being read.
    @Published private var readings: [String] = []
    /// Why a change was refused, until the person read it.
    @Published var changeFailure: InboxItemChangeFailure?
    /// Why a file could not be attached to a captured item, until the person read it.
    @Published var fileProblem: CaptureFileProblem?

    // MARK: - Properties
    /// The texts of captured items that were changed and neither saved nor given up, by the item's id.
    var sourceDrafts: [String: String] = [:]
    private var sending: Task<Void, Never>?
    private var isStopped = false

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        capture = InboxCaptureStore(models.makeInboxCapture())
    }

    // MARK: - Reading
    var isEmpty: Bool { sourceDrafts.isEmpty && draft.isEmpty(with: capture.currentState.attachment) }

    /// Whether something went wrong that the person has not read yet.
    var hasNews: Bool { draft.hasProblem || isChangeRefused }

    /// Whether a change of a captured item did not go through, which the person has not read yet.
    var isChangeRefused: Bool { changeFailure != nil || fileProblem != nil }

    /// Whether quitting would lose something: what is not sent, or a refused change the person does not know of.
    var isLostByQuitting: Bool { !isEmpty || isChangeRefused }

    /// Whether a capture or a change of a captured item is on its way. A file that is read for an item is a change.
    var isSending: Bool {
        capture.currentState.sending || !capture.currentState.changing.isEmpty || !changes.isEmpty
            || !readings.isEmpty
    }

    /// Whether a change of the item is on its way or waits for its turn.
    func isChanging(_ itemId: String) -> Bool {
        capture.currentState.changing.contains(itemId) || readings.contains(itemId)
            || changes.contains { $0.itemId == itemId }
    }

    // MARK: - Changing
    /// Saves `text` instead of `stored`, the one the captured item has. A text the server refuses is a draft again.
    func save(_ text: String, of itemId: String, stored: String) {
        change(itemId, with: .editText(itemId: itemId, text: text, stored: stored), restoring: text)
    }

    /// Deletes the captured item. What was typed for it and not saved goes with it, unless the server refuses.
    func delete(_ itemId: String) {
        change(itemId, with: .deleteItem(itemId: itemId), restoring: sourceDrafts.removeValue(forKey: itemId))
    }

    /// Reads `file` and attaches it to the captured item, whatever is selected by then and also without the page.
    func read(_ file: CaptureFileReading, to itemId: String) {
        readings.append(itemId)
        Task {
            let result = await file.result()
            guard !isStopped else { return }
            switch result {
            case .success(let read): attach(read, to: itemId)
            case .failure(let problem): fileProblem = problem
            }
            // The change is there by now, so the item is changing without a gap.
            if let index = readings.firstIndex(of: itemId) { readings.remove(at: index) }
        }
    }

    private func attach(_ file: CaptureFile, to itemId: String) {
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

    /// Takes the text of a capture that went through away, also when no page is there to be told.
    func followCapture() {
        if draft.wentThrough(in: capture.currentState) { draft.captured() }
    }

    /// Gives up the changes that wait: the session they belong to ended.
    func stop() {
        isStopped = true
        sending?.cancel()
        changes = []
        readings = []
        draft.stop()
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
