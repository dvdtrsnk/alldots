import Combine
import CoreKit
import Foundation

/// The files of what the Inbox shows. It asks the screen model that lists an attachment for its local file, one at a
/// time, keeps where the file is, and says which one Quick Look shows. The pictures of the open card are asked for
/// without the person; a failure of such a one is silent.
@MainActor
final class InboxAttachments: ObservableObject {

    // MARK: - Owner
    /// What lists an attachment: a card, or an item captured today.
    enum Owner: Hashable {

        case card(String)
        case item(String)
    }

    private struct Request: Equatable {

        let owner: Owner
        let attachmentId: String
    }

    // MARK: - Dependencies
    private let open: (Owner, String) -> Void
    private let close: (Owner) -> Void

    // MARK: - Published Properties
    @Published private(set) var files: [String: URL] = [:]
    /// The attachment the person waits for.
    @Published private(set) var openingId: String?
    /// The file Quick Look shows.
    @Published var shown: URL?
    /// Why the attachment the person asked for cannot be shown.
    @Published var failure: Failed?

    // MARK: - Properties
    private var current: Request?
    private var waiting: [Request] = []
    private var refused: Set<String> = []

    // MARK: - Init
    init(open: @escaping (Owner, String) -> Void, close: @escaping (Owner) -> Void) {
        self.open = open
        self.close = close
    }

    // MARK: - Methods
    /// The files of `attachments` that are on the device, for Quick Look to go through.
    func urls(of attachments: [InboxAttachment]) -> [URL] { attachments.compactMap { files[$0.id] } }

    /// Shows the attachment in Quick Look, as soon as its file is on the device.
    func show(_ attachmentId: String, of owner: Owner) {
        if let file = files[attachmentId] {
            openingId = nil
            shown = file
            return
        }
        openingId = attachmentId
        let request = Request(owner: owner, attachmentId: attachmentId)
        guard current != request else { return }
        // The model opens one at a time, so what was being made ready waits behind this one.
        if let current { waiting.insert(current, at: 0) }
        current = nil
        waiting.removeAll { $0 == request }
        waiting.insert(request, at: 0)
        next()
    }

    /// What is selected now has `attachments`. A file the person asked for elsewhere is still fetched, but no longer
    /// shown over it.
    func select(_ attachments: [InboxAttachment]) {
        if !attachments.contains(where: { $0.id == openingId }) { openingId = nil }
    }

    /// Makes the files with a thumbnail ready, in the place of those asked for before.
    func prepare(_ attachments: [InboxAttachment], of owner: Owner) {
        waiting = attachments
            .filter { $0.hasThumbnail && files[$0.id] == nil && !refused.contains($0.id) }
            .map { Request(owner: owner, attachmentId: $0.id) }
            .filter { $0 != current }
        next()
    }

    /// What the model of `owner` says of the attachment it was asked for.
    func take(_ preview: AttachmentPreview?) {
        guard let request = current, let preview, preview.attachmentId == request.attachmentId else { return }
        if let url = preview.url {
            files[request.attachmentId] = url
            if openingId == request.attachmentId {
                openingId = nil
                shown = url
            }
        } else if let failure = preview.failure {
            refused.insert(request.attachmentId)
            if openingId == request.attachmentId {
                openingId = nil
                self.failure = failure
            }
        } else {
            return
        }
        current = nil
        close(request.owner)
        next()
    }

    // MARK: - Private
    private func next() {
        guard current == nil, !waiting.isEmpty else { return }
        let request = waiting.removeFirst()
        current = request
        open(request.owner, request.attachmentId)
    }
}
