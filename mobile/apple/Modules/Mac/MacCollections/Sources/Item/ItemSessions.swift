import Combine
import CoreKit
import MacKit
import QuickLook
import SwiftUI

/// The items a page changes without showing them: the rows of a table whose value is picked, that are deleted or
/// whose file is looked at. Each has its own shared ViewModel, which lives on after the popover that asked for it, so
/// that a write it began is finished and its refusal is shown.
@MainActor
final class ItemSessions: ObservableObject {

    // MARK: - Session
    @MainActor
    final class Session {

        let id: String
        /// The tenant the item is in, `nil` for the person's own.
        let spaceId: String?
        let store: ItemStore
        private var waiting: [(ItemStore) -> Void] = []
        /// An edit was sent before the item was read; the shared layer writes it once it is.
        private var savesUnread = false

        var identity: ObjectIdentifier { ObjectIdentifier(self) }

        init(id: String, spaceId: String? = nil, store: ItemStore) {
            self.id = id
            self.spaceId = spaceId
            self.store = store
        }

        /// Runs `action` once the item is read, at once when it is.
        func whenRead(_ action: @escaping (ItemStore) -> Void) {
            if store.state.phase == .content { action(store) } else { waiting.append(action) }
        }

        /// Saves `edit`, also of an item that is not read yet and whose page goes away meanwhile.
        func save(_ edit: ItemAction.Edit) {
            if store.state.phase != .content { savesUnread = true }
            store.write(.edit(edit))
        }

        /// Reads the item again, for the edits that wait for it too, also when its page goes away meanwhile.
        func retry() { store.send(.retry, keepingWhile: { $0.isWriting || $0.phase == .loading }) }

        /// Why the item could not be read, while something waits for it.
        var readFailure: Failed? {
            guard store.state.phase == .error, savesUnread || !waiting.isEmpty else { return nil }
            return Failed(kind: store.state.failure)
        }

        func follow(_ state: ItemState) {
            guard state.phase == .content else { return }
            savesUnread = false
            let actions = waiting
            waiting = []
            actions.forEach { $0(store) }
        }

        var isBusy: Bool {
            let state = store.state
            return savesUnread || !waiting.isEmpty || state.isWriting || state.deletion != nil || state.preview != nil
                || state.bring != nil || state.question != nil || state.move != ItemMoveView()
        }
    }

    // MARK: - Properties
    @Published private(set) var open: [Session] = []
    /// How many idle items stay, so that going back to a row finds it read.
    private let kept = 3

    // MARK: - Methods
    /// The session of the item `id` of the tenant `spaceId`, made when there is none.
    func session(_ id: String, databaseKey: String?, spaceId: String?, models: (any ScreenModelFactory)?) -> Session? {
        if let session = open.first(where: { $0.id == id && $0.spaceId == spaceId }) { return session }
        guard let models else { return nil }
        let model = models.content(in: spaceId).makeItem(itemId: id, databaseKey: databaseKey)
        let session = Session(id: id, spaceId: spaceId, store: ItemStore(model))
        let idle = open.filter { !$0.isBusy }
        let dropped = Set(idle.dropLast(kept).map(\.identity))
        open = open.filter { !dropped.contains($0.identity) } + [session]
        return session
    }

    func close(_ id: String, spaceId: String? = nil) { open.removeAll { $0.id == id && $0.spaceId == spaceId } }
}

/// Follows the open sessions behind a page and shows what they have to say.
struct ItemSessionHost: View {

    // MARK: - Dependencies
    @ObservedObject var sessions: ItemSessions

    // MARK: - Body
    var body: some View {
        ZStack {
            ForEach(sessions.open, id: \.identity) { session in
                SessionView(session: session, store: session.store) {
                    sessions.close(session.id, spaceId: session.spaceId)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

private struct SessionView: View {

    // MARK: - Dependencies
    let session: ItemSessions.Session
    @ObservedObject var store: ItemStore
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .observing(store) { effect in if effect == .close { close() } }
            .onChange(of: store.state, initial: true) { _, state in session.follow(state) }
            .itemAlerts(store)
            .filePreview(store)
            .alert(
                Text("item.readFailed", bundle: .module),
                isPresented: Binding(get: { session.readFailure != nil }, set: { _ in }),
                presenting: session.readFailure
            ) { _ in
                Button { session.retry() } label: { Text("picker.retry", bundle: .module) }
                // What waited for the item goes with its session.
                Button(role: .cancel, action: close) { Text("delete.cancel", bundle: .module) }
            } message: { failure in
                Text(verbatim: failure.kind.macMessage)
            }
    }
}

// MARK: - Preview
extension View {

    /// Shows the file `store` downloads in the system's Quick Look panel, and tells it when the panel closes; not on a
    /// page that shows the file itself (`isInline`).
    @ViewBuilder
    func filePreview(_ store: ItemStore, isInline: Bool = false) -> some View {
        if isInline { self } else { modifier(FilePreview(store: store)) }
    }
}

private struct FilePreview: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var store: ItemStore
    @State private var url: URL?
    /// The file was downloaded and could not be written for the preview.
    @State private var isUnwritable = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .quickLookPreview($url)
            .onChange(of: store.state.preview) { _, preview in
                guard let preview, preview.status == .ready else { return }
                url = TemporaryFile.write(preview)
                isUnwritable = url == nil
            }
            .onChange(of: url) { old, new in
                if let old, old != new { TemporaryFile.remove(old) }
                if new == nil, store.state.preview != nil { store.send(.preview(.close)) }
            }
            .onDisappear { if let url { TemporaryFile.remove(url) } }
            .alert(
                Text("preview.failed", bundle: .module),
                isPresented: Binding(
                    get: { store.state.preview?.status == .error || isUnwritable },
                    // The answer may have asked for the file again already.
                    set: { if !$0, store.currentState.preview?.status != .loading { close() } }
                )
            ) {
                if let key = store.state.fields.first(where: \.isFile)?.propertyKey {
                    Button {
                        isUnwritable = false
                        store.send(.preview(.load(propertyKey: key)))
                    } label: {
                        Text("picker.retry", bundle: .module)
                    }
                }
                Button(role: .cancel, action: close) {
                    Text("collection.writeFailed.ok", bundle: .module)
                }
            } message: {
                Text(verbatim: (store.state.preview?.failure).macMessage)
            }
    }

    private func close() {
        isUnwritable = false
        store.send(.preview(.close))
    }
}

// MARK: - Files
private extension FieldView {

    var isFile: Bool { if case .blob = content { true } else { false } }
}
