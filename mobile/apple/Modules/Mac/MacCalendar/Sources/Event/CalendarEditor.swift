import Combine
import CoreKit
import MacKit
import SwiftUI

/// The editing of one event or task: its shared details and what is typed and not written yet. It belongs to the page
/// and not to the popover that shows it, so that closing the popover writes what was typed, and a question about a
/// repeating event is asked even then. `CalendarDesk` keeps it until that is done, even when the page is gone.
@MainActor
final class CalendarEditor: ObservableObject, Identifiable {

    // MARK: - Types
    typealias Store = ScreenStore<ItemDetailsState, ItemDetailsAction, ItemDetailsEffect>

    /// A text of the item that is written when the person leaves it.
    enum Field: Hashable, CaseIterable {

        case title, place, url, notes

        /// The text that `action` writes.
        init?(writtenBy action: ItemDetailsAction) {
            switch action {
            case .setTitle: self = .title
            case .setPlace: self = .place
            case .setUrl: self = .url
            case .setDescription: self = .notes
            case .retry, .dismissNotice, .loadChoices, .searchProjects, .toggleDone, .skip, .setFlagged, .setReminder,
                 .setDate, .setTimed, .setEnded, .setTimeFrom, .setTimeTo, .setAllDay, .setRepeat, .setRepeatRule,
                 .skipOccurrence, .setHabit, .setSeriesEnd, .applyScope, .cancelScope, .selectProject, .togglePerson,
                 .removeFile, .unlink, .relink, .setStart, .setEnd, .setAlert, .setTravel, .selectCalendar, .delete,
                 .deleteFollowing, .answerAttendance, .invite, .removeAttendee, .loadSubtasks, .addSubtask,
                 .toggleSubtask, .openPerson:
                return nil
            }
        }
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
    /// The text whose change the shared details were told last, which a question is then about.
    private var asked: Field?
    private var isAsking = false
    private var isTelling = false
    private let asker: any CalendarAsking
    /// The page that shows the item, while there is one.
    weak var board: CalendarBoard?
    private var following: AnyCancellable?
    private var observing: Task<Void, Never>?

    // MARK: - Init
    init(
        kind: ItemKind, key: String, model: any ItemDetailsScreenModel, board: CalendarBoard? = nil,
        asker: any CalendarAsking = CalendarAlerts()
    ) {
        self.kind = kind
        self.key = key
        self.board = board
        self.asker = asker
        store = Store(model)
        following = store.$state.sink { [weak self] state in
            self?.settle(state)
            self?.tell(state)
            if state.askingScope { self?.ask() } else { self?.sendWaiting() }
        }
        observing = Task { [store, weak self] in await store.observe { self?.handle($0) } }
    }

    deinit { observing?.cancel() }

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

    private func drop(_ field: Field) {
        sent[field] = nil
        typed[field] = nil
    }

    /// The popover closed: everything typed is written.
    func close() {
        Field.allCases.forEach(commit)
        isClosed = true
    }

    /// Whether something is still to be written, asked or told.
    var isBusy: Bool {
        let state = store.currentState
        return !waiting.isEmpty || state.askingScope || state.saving || state.notice != nil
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
        while !waiting.isEmpty, !store.currentState.askingScope {
            let action = waiting.removeFirst()
            asked = Field(writtenBy: action)
            store.send(action)
        }
    }
}

// MARK: - Questions
extension CalendarEditor {

    /// Asks what the shared details wait to be told. The question is not a part of the page, which may be gone or
    /// behind another tab by now.
    private func ask() {
        guard store.currentState.askingScope, !isAsking else { return }
        isAsking = true
        asker.askScope(near: board?.window) { [weak self] scope in
            guard let self, isAsking else { return }
            isAsking = false
            answer(scope)
        }
    }

    /// nil drops the change; its field then shows the stored text again.
    private func answer(_ scope: CalendarChangeScope?) {
        if scope == nil, let field = asked { drop(field) }
        store.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
        sendWaiting()
        // The next change may ask at once, which the store does not see as a change of the state.
        ask()
    }

    private func tell(_ state: ItemDetailsState) {
        guard let notice = state.notice, !isTelling else { return }
        isTelling = true
        asker.tell(notice.kind, near: board?.window) { [weak self] in
            self?.isTelling = false
            self?.store.send(.dismissNotice)
        }
    }

    /// The app is about to quit: no question goes to a sheet any more, whose answer nobody would wait for.
    func stopAsking() { isAsking = true }

    /// Writes everything before the app quits, with the questions asked one after another on the spot.
    func finishNow() {
        stopAsking()
        close()
        while store.currentState.askingScope {
            let scope = asker.askScopeNow()
            store.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
            sendWaiting()
        }
    }

    private func handle(_ effect: ItemDetailsEffect) {
        switch effect {
        case .deleted:
            // An editor that is only kept for its last write has nothing on screen to close.
            guard !isClosed else { return }
            board?.isOpen = false
            board?.selection = nil
        case .showPerson(let personId):
            board?.isOpen = false
            board?.open(.collectionItem(id: personId, databaseKey: "people"), nil)
        }
    }
}

// MARK: - Board
extension CalendarBoard {

    /// Begins the editing of `item`, or goes on with it.
    func editor(for item: CalendarItem, models: any ScreenModelFactory) -> CalendarEditor {
        if let known = desk.editor(for: item.key, in: self) { return known }
        let kind: ItemKind = item.isTask ? .task : .event
        let editor = CalendarEditor(
            kind: kind, key: item.key, model: models.makeItemDetails(kind: kind, itemId: item.id), board: self
        )
        desk.keep(editor)
        return editor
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
