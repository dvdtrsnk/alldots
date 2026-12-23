import CoreKit

/// What the person writes into the Inbox and has not sent: the capture with its file, and changed texts of captured
/// items. It is apart from the page, so that the next Inbox goes on with what was written when the page closed.
@MainActor
final class InboxWriting {

    // MARK: - Properties
    let capture: InboxCaptureStore
    let draft = InboxCaptureDraft()
    /// The texts of captured items that were changed and neither saved nor given up, by the item's id.
    var sourceDrafts: [String: String] = [:]
    /// The items whose changed text is on its way to the server.
    private var saving: Set<String> = []

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        capture = InboxCaptureStore(models.makeInboxCapture())
    }

    // MARK: - Reading
    var isEmpty: Bool { sourceDrafts.isEmpty && draft.isEmpty(with: capture.currentState.attachment) }

    /// Whether a capture or a change of a captured item is on its way.
    var isSending: Bool {
        capture.currentState.sending || !capture.currentState.changing.isEmpty || !saving.isEmpty
    }

    // MARK: - Methods
    /// Saves `text` as the one of the captured item. A text the server refuses is a draft again.
    func save(_ text: String, of itemId: String) {
        saving.insert(itemId)
        capture.change(itemId, with: .editText(itemId: itemId, text: text))
        Task {
            await capture.wait { $0.changing.contains(itemId) }
            saving.remove(itemId)
            if capture.currentState.changeFailure != nil, sourceDrafts[itemId] == nil { sourceDrafts[itemId] = text }
        }
    }
}
