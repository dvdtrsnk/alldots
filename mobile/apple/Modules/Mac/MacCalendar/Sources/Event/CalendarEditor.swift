import Combine
import CoreKit
import MacKit
import SwiftUI

/// The editing of one event or task: its shared details and what is typed and not written yet. It belongs to the page
/// and not to the popover that shows it, so that closing the popover writes what was typed, and a question about a
/// repeating event is asked even then.
@MainActor
final class CalendarEditor: ObservableObject, Identifiable {

    // MARK: - Types
    typealias Store = ScreenStore<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>

    /// A text of the item that is written when the person leaves it.
    enum Field: Hashable, CaseIterable {

        case title, place, url, notes
    }

    // MARK: - Properties
    let kind: ItemKind
    /// The key of the item on the calendar, which a write does not change.
    let key: String
    let store: Store
    nonisolated var id: ObjectIdentifier { ObjectIdentifier(self) }

    // MARK: - Published Properties
    @Published private var typed: [Field: String] = [:]
    @Published private(set) var isClosed = false
    /// The texts on their way to the shared details.
    private var sent: [Field: String] = [:]
    private var waiting: [ItemDetailsAction] = []
    private var following: AnyCancellable?

    // MARK: - Init
    init(kind: ItemKind, key: String, model: any ItemDetailsScreenModel) {
        self.kind = kind
        self.key = key
        store = Store(model)
        following = store.$state.sink { [weak self] state in
            self?.settle(state)
            if !state.askingScope { self?.sendWaiting() }
        }
    }

    // MARK: - Text
    func text(_ field: Field) -> String { typed[field] ?? stored(field) }

    func binding(_ field: Field) -> Binding<String> {
        Binding(get: { self.text(field) }, set: { if $0 != self.text(field) { self.typed[field] = $0 } })
    }

    private func stored(_ field: Field) -> String { stored(field, in: store.state) }

    private func stored(_ field: Field, in state: ItemDetailsState) -> String {
        switch field {
        case .title: state.title
        case .place: state.place
        case .url: state.url
        case .notes: state.description
        }
    }

    /// Writes what was typed into `field`; an emptied title is no title, so the stored one comes back. The text stays
    /// in the field until the shared details have it: with their old text back for a moment, the field would take that
    /// for typed and write it over the new one.
    func commit(_ field: Field) {
        guard let text = typed[field] else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let isEmptied = field == .title && trimmed.isEmpty
        guard !isEmptied, trimmed != sent[field] ?? stored(field) else {
            if sent[field] == nil { typed[field] = nil }
            return
        }
        sent[field] = trimmed
        switch field {
        case .title: enqueue(.setTitle(trimmed))
        case .place: enqueue(.setPlace(trimmed))
        case .url: enqueue(.setUrl(trimmed))
        case .notes: enqueue(.setDescription(trimmed))
        }
    }

    /// Lets go of a text the details now hold, and of every sent one when a change was refused.
    private func settle(_ state: ItemDetailsState) {
        for (field, text) in sent where state.notice != nil || stored(field, in: state) == text {
            sent[field] = nil
            if typed[field]?.trimmingCharacters(in: .whitespacesAndNewlines) == text { typed[field] = nil }
        }
    }

    /// The popover closed: everything typed is written.
    func close() {
        Field.allCases.forEach(commit)
        isClosed = true
    }

    // MARK: - Changes
    /// Makes a change after what was typed before it.
    func send(_ action: ItemDetailsAction) {
        Field.allCases.forEach(commit)
        enqueue(action)
    }

    /// The shared details hold one change of a repeating event while they ask which occurrences it is for, so the next
    /// one waits for the answer.
    private func enqueue(_ action: ItemDetailsAction) {
        waiting.append(action)
        sendWaiting()
    }

    private func sendWaiting() {
        while !waiting.isEmpty, !store.currentState.askingScope { store.send(waiting.removeFirst()) }
    }
}

// MARK: - Board
extension CalendarBoard {

    /// Begins the editing of `item`, or goes on with it.
    func editor(for item: CalendarItem, models: any ScreenModelFactory) -> CalendarEditor {
        if let known = editors.first(where: { $0.key == item.key && !$0.isClosed }) { return known }
        let kind: ItemKind = item.isTask ? .task : .event
        return CalendarEditor(kind: kind, key: item.key, model: models.makeItemDetails(kind: kind, itemId: item.id))
    }

    /// Keeps `editor` until what it writes is on its way and nothing is left to ask.
    func retire(_ editor: CalendarEditor) {
        editor.close()
        Task { [weak self] in
            repeat {
                guard (try? await Task.sleep(for: .seconds(30))) != nil else { return }
            } while editor.store.state.askingScope
            self?.editors.removeAll { $0 === editor }
        }
    }
}

/// Follows an editor for as long as the page keeps it, whether or not its popover is open, and asks what it needs to
/// know: which occurrences a change is for, and that a change was refused.
struct CalendarEditorHost: View {

    // MARK: - Dependencies
    @ObservedObject var editor: CalendarEditor
    @ObservedObject private var store: CalendarEditor.Store
    let board: CalendarBoard

    // MARK: - Init
    init(editor: CalendarEditor, board: CalendarBoard) {
        self.editor = editor
        store = editor.store
        self.board = board
    }

    // MARK: - Body
    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .observing(store) { [weak board, editor] effect in
                switch effect {
                case .deleted:
                    // An editor that is only kept for its last write has nothing on screen to close.
                    guard !editor.isClosed else { return }
                    board?.isOpen = false
                    board?.selection = nil
                case .showPerson(let personId):
                    board?.isOpen = false
                    board?.open(.collectionItem(id: personId, databaseKey: "people"), nil)
                }
            }
            .modifier(CalendarScopeQuestion(isAsking: store.state.askingScope) { scope in
                store.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
            })
            .alert(
                Text("calendar.problem.title", bundle: .module),
                isPresented: Binding(get: { store.state.notice != nil }, set: { _ in store.send(.dismissNotice) }),
                actions: { Button { } label: { Text("calendar.problem.dismiss", bundle: .module) } },
                message: { Text(verbatim: store.state.notice.macMessage) }
            )
    }
}

/// Asks whether a change of a repeating event is for this event only or for the later ones too.
struct CalendarScopeQuestion: ViewModifier {

    let isAsking: Bool
    /// The answer, nil for Cancel.
    let answer: @MainActor (CalendarChangeScope?) -> Void

    func body(content: Content) -> some View {
        content.alert(
            Text("calendar.scope.title", bundle: .module),
            // Each button answers the shared model, which then stops asking.
            isPresented: Binding(get: { isAsking }, set: { _ in }),
            actions: {
                Button { answer(.thisEvent) } label: { Text("calendar.scope.thisEvent", bundle: .module) }
                Button { answer(.futureEvents) } label: { Text("calendar.scope.futureEvents", bundle: .module) }
                Button(role: .cancel) { answer(nil) } label: { Text("calendar.scope.cancel", bundle: .module) }
            },
            message: { Text("calendar.scope.message", bundle: .module) }
        )
    }
}
