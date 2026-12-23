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
        case .thread, .chats, .approvals, .approval, .status: nil
        }
    }
}

/// Whether the chat is open, what it opens on and what is pushed on it. A scene has one, and it is what the bubble, the
/// project agent page and the screens of the chat itself ask to show something.
@MainActor
final class SempChatPresenter: ObservableObject {

    // MARK: - Published Properties
    @Published var isPresented = false
    @Published var path: [SempRoute] = []
    @Published private(set) var root = SempRoute.latest

    // MARK: - Methods
    /// Opens the chat on `route`, replacing what an open chat showed.
    func present(_ route: SempRoute = .latest) {
        path = []
        root = route
        isPresented = true
    }

    /// Pushes `route` on the open chat.
    func push(_ route: SempRoute) {
        path.append(route)
    }

    /// Shows `route` over what an open chat shows, unless it is the page on top already, or opens the chat on it.
    func show(_ route: SempRoute) {
        guard isPresented else { return present(route) }
        if (path.last ?? root) != route { push(route) }
    }

    /// Closes what the chat shows of the shared space `id`, which the person lost: its first page of that space goes
    /// with every page over it, and a chat that started on one starts on the latest chat.
    func closeSpace(_ id: String) {
        if root.space == id {
            path = []
            root = .latest
        } else if let first = path.firstIndex(where: { $0.space == id }) {
            path.removeSubrange(first...)
        }
    }

    func dismiss() {
        isPresented = false
    }
}
