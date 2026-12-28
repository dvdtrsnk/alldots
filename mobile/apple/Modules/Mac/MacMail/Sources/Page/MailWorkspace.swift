import Combine
import CoreKit
import MacKit
import SwiftUI

typealias MailThreadsStore = ScreenStore<MailThreadsState, MailThreadsAction, MailThreadsEffect>
typealias MailThreadStore = ScreenStore<MailThreadState, MailThreadAction, MailThreadEffect>
typealias MailDraftsStore = ScreenStore<MailDraftsState, MailDraftsAction, Never>
typealias MailFoldersStore = ScreenStore<MailFoldersState, MailFoldersAction, MailFoldersEffect>

/// A list of threads and its name, nil for the mail as a whole, or the unsent drafts of every mailbox.
struct MailPlace: Hashable {

    /// `start` is then that of no list the page shows.
    static var drafts: MailPlace { MailPlace(title: mailText("mail.drafts.title"), isDrafts: true) }

    var start = MailListStart()
    var title: String?
    var isDrafts = false
}

/// The conversation that is open beside the list.
struct MailOpenThread {

    let id: String
    let store: MailThreadStore
}

/// What the three columns of the mail share: the list that is shown, the threads selected in it and the conversation
/// that is open. It decides only what is on screen; what a thread is and what happens to it is the shared layer's.
@MainActor
final class MailWorkspace: ObservableObject {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    /// How long the arrow keys rest on a thread before it opens, because opening marks it read.
    private let openingDelay: Duration

    // MARK: - Published Properties
    @Published private(set) var place: MailPlace
    @Published private(set) var threads: MailThreadsStore
    @Published private(set) var open: MailOpenThread?
    @Published var cursor = MacListCursor<String>()

    // MARK: - Properties
    /// The row of the open thread as the list last had it. Reading a thread takes it out of a list of unread ones, and
    /// the row must not vanish from under the person who reads it.
    private var openRow: OpenRow?
    /// Whether the person sees the page now. What arrives meanwhile is read only once they do.
    var isWatched = true {
        didSet {
            guard isWatched, hasUnseen else { return }
            hasUnseen = false
            open?.store.send(.refresh)
        }
    }
    /// The open conversation got a message while nobody watched.
    private var hasUnseen = false
    /// The threads this page moved, whose place the next one takes.
    private var leaving: Set<String> = []
    private var opening: Task<Void, Never>?
    /// The view of the list the selection was made in.
    private var shownView: [String?] = []
    /// The page reads the stores through the workspace, so a change of theirs is one of the workspace.
    private var threadsChanges: AnyCancellable?
    private var openChanges: AnyCancellable?

    private struct OpenRow {

        var thread: MailThreadItem
        /// The row as it was before a mark of this page that the server has not confirmed.
        var unmarked: MailThreadItem?
        let index: Int
        let view: [String?]
    }

    // MARK: - Init
    init(place: MailPlace, models: any ScreenModelFactory, openingDelay: Duration = .milliseconds(220)) {
        self.models = models
        self.place = place
        self.openingDelay = openingDelay
        threads = ScreenStore(models.makeMailThreads(start: place.start))
        followThreads()
    }

    // MARK: - Reading
    /// The rows of the list, with the open thread in its place also when the list lost it.
    var rows: [MailThreadItem] {
        guard !place.isDrafts else { return [] }
        var rows = threads.state.threads
        guard let openRow, openRow.view == threads.state.view, !leaving.contains(openRow.thread.id),
            !rows.contains(where: { $0.id == openRow.thread.id })
        else { return rows }
        // The newest thread is first, but in the results of a search.
        let time = openRow.thread.lastMessageAt
        let place = threads.state.search.isEmpty
            ? rows.firstIndex { $0.lastMessageAt < time } ?? rows.count
            : min(openRow.index, rows.count)
        rows.insert(openRow.thread, at: place)
        return rows
    }

    /// The threads a command is for: the selected ones, or the open one.
    var targets: [String] {
        let selected = cursor.selection(in: rows.map(\.id))
        return selected.isEmpty ? (open.map { [$0.id] } ?? []) : selected
    }

    // MARK: - Places
    func show(_ place: MailPlace) {
        guard place != self.place else { return }
        self.place = place
        threads = ScreenStore(models.makeMailThreads(start: place.start))
        followThreads()
        cursor.clear()
        close()
    }

    // MARK: - Selecting
    func click(_ id: String, modifiers: NSEvent.ModifierFlags) {
        cursor.click(id, in: rows.map(\.id), modifiers: modifiers)
        follow(after: .zero)
    }

    /// The keyboard moved the cursor.
    func moved() { follow(after: openingDelay) }

    func clearSelection() {
        cursor.clear()
        close()
    }

    /// Opens the thread `id` at once, selected alone.
    func select(_ id: String?) {
        cursor.select(id)
        follow(after: .zero)
    }

    /// The conversation follows a single selection; of several threads the page shows how many there are.
    private func follow(after delay: Duration) {
        opening?.cancel()
        shownView = threads.state.view
        guard cursor.selected.count == 1, let id = cursor.selected.first else { return }
        guard id != open?.id else { return }
        guard delay > .zero else { return show(thread: id) }
        opening = Task { [weak self] in
            guard (try? await Task.sleep(for: delay)) != nil else { return }
            self?.show(thread: id)
        }
    }

    private func show(thread id: String) {
        openRow = nil
        hasUnseen = false
        remember(id, in: threads.state.threads)
        let store = ScreenStore(models.makeMailThread(threadId: id))
        openChanges = store.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }
        open = MailOpenThread(id: id, store: store)
    }

    private func followThreads() {
        threadsChanges = threads.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }
    }

    private func close() {
        opening?.cancel()
        hasUnseen = false
        openChanges = nil
        openRow = nil
        open = nil
    }

    private func remember(_ id: String, in rows: [MailThreadItem]) {
        guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
        openRow = OpenRow(thread: rows[index], index: index, view: threads.state.view)
    }

    // MARK: - List
    /// The list went from `old` to `new`, by a command of this page, by the person elsewhere or by new mail.
    func listChanged(from old: MailThreadsState, to new: MailThreadsState) {
        // The list is read again after each change of it, and then the server has the mark.
        if old.refreshing && !new.refreshing { openRow?.unmarked = nil }
        // While another view loads, the list has no rows to compare with.
        guard new.phase == .content else { return }
        rowsChanged(from: old.threads, to: new.threads, isRead: old.refreshing && !new.refreshing)
    }

    /// `isRead` says that the list was just read again, after which the open conversation may have changed too, in what
    /// its row does not show: where it is filed, its tasks.
    private func rowsChanged(from old: [MailThreadItem], to new: [MailThreadItem], isRead: Bool) {
        let ids = new.map(\.id)
        if let open {
            let row = new.first { $0.id == open.id }
            if row == nil && leaving.contains(open.id) {
                cursor.follow(from: old.map(\.id), to: ids)
                close()
                if let next = cursor.current { select(next) }
            } else if let row, let openRow, openRow.thread.conversation != row.conversation {
                hasUnseen = !isWatched
                open.store.send(isWatched ? .refresh : .reload)
            } else if isRead, open.store.state.phase == .content, !open.store.state.refreshing {
                open.store.send(.reload)
            }
            if row != nil {
                remember(open.id, in: new)
            } else if let thread = openRow?.thread, old.contains(where: { $0.id == open.id }) {
                // Being read is what took it out of a list of unread ones.
                openRow?.thread = thread.marked(unread: false)
            }
        }
        leaving.formIntersection(ids)
        if threads.state.view == shownView {
            cursor.follow(from: old.map(\.id), to: rows.map(\.id))
        } else {
            // Another search or filter shows where the open thread is in it. One without it closes the thread, or the
            // commands would act on a thread the list does not show.
            shownView = threads.state.view
            if let open, ids.contains(open.id) { cursor.select(open.id) } else { clearSelection() }
        }
    }

    /// A change of the list did not go through: the threads it was for stay, as they were.
    func refused() {
        leaving = []
        guard let unmarked = openRow?.unmarked else { return }
        objectWillChange.send()
        openRow?.thread = unmarked
        openRow?.unmarked = nil
    }

    // MARK: - Commands
    func move(_ ids: [String], _ move: MailThreadMove) {
        guard !ids.isEmpty else { return }
        dismissFailure()
        let old = rows
        leaving.formUnion(ids)
        // The list has no row left that could go when it had lost the open thread before.
        if old != rows { rowsChanged(from: old, to: rows, isRead: false) }
        threads.send(.move(threadIds: ids, move))
    }

    func setRead(_ ids: [String], _ read: Bool) {
        dismissFailure()
        markOpenRow(ids, unread: !read)
        threads.send(.setRead(threadIds: ids, read))
    }

    func setFlagged(_ ids: [String], _ flagged: Bool) {
        dismissFailure()
        markOpenRow(ids, flagged: flagged)
        threads.send(.setFlagged(threadIds: ids, flagged))
    }

    /// A new action takes the notice of the last refused one away, so that a refusal of its own is seen as a new one.
    private func dismissFailure() {
        if threads.currentState.actionFailed { threads.sendNow(.dismissFailure) }
    }

    /// The row of the open thread follows by itself while the list has none.
    private func markOpenRow(_ ids: [String], unread: Bool? = nil, flagged: Bool? = nil) {
        guard let thread = openRow?.thread, ids.contains(thread.id) else { return }
        objectWillChange.send()
        if openRow?.unmarked == nil { openRow?.unmarked = thread }
        openRow?.thread = thread.marked(unread: unread, flagged: flagged)
    }
}

// MARK: - View
extension MailThreadsState {

    /// What the list shows, by its search and filters; nothing while another view of it loads.
    fileprivate var view: [String?] {
        guard phase == .content else { return ["loading"] }
        return ["\(filter)", search, mailboxId, projectId, String(includeSubprojects)]
    }
}

// MARK: - Rows
extension MailThreadItem {

    /// What a new message or a draft changes, and reading, flagging or filing does not.
    fileprivate var conversation: [String] { [lastMessageAt, String(messageCount), String(hasSempDraft)] }

    fileprivate func marked(unread: Bool? = nil, flagged: Bool? = nil) -> MailThreadItem {
        MailThreadItem(
            threadId: threadId, subject: subject, lastMessageAt: lastMessageAt, senderName: senderName,
            senderAddress: senderAddress, senderRelationship: senderRelationship, messageCount: messageCount,
            preview: preview, hasAttachment: hasAttachment, unread: unread ?? self.unread,
            flagged: flagged ?? self.flagged,
            mailboxNames: mailboxNames, projectName: projectName, companyName: companyName,
            hasSempDraft: hasSempDraft, fromSubproject: fromSubproject
        )
    }

    /// The name the row says, the address of a sender without one.
    var sender: String { senderName.isEmpty ? senderAddress : senderName }

    /// The thread for Semp.
    var sempTarget: SempTarget {
        SempTarget(kind: .mail, title: subject, meta: senderName, mailThreadId: threadId)
    }
}
