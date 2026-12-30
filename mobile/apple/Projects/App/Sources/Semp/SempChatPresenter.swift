import Combine
import CoreKit
import Foundation

/// A page of the chat's own stack. The chat is presented over the whole app and keeps a stack of its own, apart from
/// the tabs'.
enum SempRoute: Hashable {

    /// A conversation: the latest chat, a new one, a thread of the history, the thread of an Inbox item.
    case thread(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?
    )
    case chats
    case approvals
    /// The approvals with one request on top, which a notification names: a personal one, or one of a space.
    case approval(id: String, spaceId: String?)
    case status
    /// What one reply of a chat changed in one item.
    case review(messageId: String, itemId: String)
    /// One of the person's own runs, or with a `space` a run of that space.
    case run(runId: String, messageId: String?, space: String? = nil)

    /// The main chat, which the bubble opens: the latest chat the person had.
    static let latest = SempRoute.thread(start: .latest, threadId: nil, inboxItemId: nil, title: nil, meta: nil)
    /// A new, empty chat.
    static let new = SempRoute.thread(start: .new, threadId: nil, inboxItemId: nil, title: nil, meta: nil)

    /// The shared space whose data the page shows, nil for a page of the person's own. The approvals hold requests of
    /// several tenants and belong to none.
    var space: String? {
        switch self {
        case .run(_, _, let space): space
        case .thread, .chats, .approvals, .approval, .status, .review: nil
        }
    }
}

/// Whether the chat is open, what it opens on and what is pushed on it. A scene has one, and it is what the bubble, the
/// project agent page and the screens of the chat itself ask to show something.
@MainActor
final class SempChatPresenter: ObservableObject {

    // MARK: - Published Properties
    @Published var isPresented = false
    @Published var path: [SempRoute] = [] {
        didSet { closeLostSpaces() }
    }
    @Published private(set) var root = SempRoute.latest {
        didSet { closeLostSpaces() }
    }

    // MARK: - Properties
    /// The shared spaces the person lost while the chat still holds a page of them.
    private var lostSpaces: Set<String> = []

    // MARK: - Methods
    /// Opens the chat on `route`, replacing what an open chat showed.
    func present(_ route: SempRoute = .latest) {
        forgetLoss(of: route.space)
        path = []
        root = route
        isPresented = true
    }

    /// Pushes `route` on the open chat.
    func push(_ route: SempRoute) {
        forgetLoss(of: route.space)
        path.append(route)
    }

    /// Shows `route` over what an open chat shows, unless it is the page on top already, or opens the chat on it.
    func show(_ route: SempRoute) {
        guard isPresented else { return present(route) }
        if (path.last ?? root) != route { push(route) }
    }

    /// The person lost the shared space `id`. Once the page on top is of that space, at once or when the person comes
    /// back to it, the chat's first page of the space goes with every page over it, and a chat that started on one
    /// starts on the latest chat. Until then a page of the person's own stays, with what is typed in it.
    func closeSpace(_ id: String) {
        lostSpaces.insert(id)
        closeLostSpaces()
    }

    /// The runs of a shared project that came back to its owner ended with the sharing and none of them comes back,
    /// so their pages close as those of a lost project do. A move of one item, and a project that is shared, leave the
    /// chat as it is: a run stays where it was made, and the approvals and threads belong to no tenant.
    func move(_ item: MovedItem) {
        guard item.everything, item.to == nil, let from = item.from else { return }
        closeSpace(from)
    }

    func dismiss() {
        isPresented = false
    }
}

// MARK: - Lost spaces
private extension SempChatPresenter {

    /// Each change this makes to the root or the path asks again, so the pages of a second lost space go too.
    func closeLostSpaces() {
        guard !lostSpaces.isEmpty else { return }
        if let space = (path.last ?? root).space, lostSpaces.contains(space) {
            if root.space == space {
                // The root first: with the lost page still under it, an emptied path would ask for the same again.
                root = .latest
                path = []
            } else if let first = path.firstIndex(where: { $0.space == space }) {
                path.removeSubrange(first...)
            }
        }
        let held = Set(([root] + path).compactMap(\.space))
        lostSpaces.formIntersection(held)
    }

    /// A page of `space` is about to open, which a person invited to the space again does while the chat still holds a
    /// page from before the loss. When the space is still lost, the first read of the new page finds the loss again.
    func forgetLoss(of space: String?) {
        if let space { lostSpaces.remove(space) }
    }
}
