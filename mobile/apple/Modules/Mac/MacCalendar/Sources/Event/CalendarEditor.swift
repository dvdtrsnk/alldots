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
            case .retry, .dismissNotice, .loadChoices, .searchProjects, .searchOwnPeople, .toggleDone, .skip, .setFlagged, .setReminder,
                 .setDate, .setTimed, .setEnded, .setTimeFrom, .setTimeTo, .setAllDay, .setRepeat, .setRepeatRule,
                 .skipOccurrence, .setHabit, .setSeriesEnd, .applyScope, .cancelScope, .selectProject, .togglePerson,
                 .removeFile, .unlink, .relink, .setStart, .setEnd, .setAlert, .setTravel, .selectCalendar, .delete,
                 .deleteFollowing, .answerAttendance, .invite, .removeAttendee, .loadSubtasks, .addSubtask,
                 .toggleSubtask, .openPerson, .setAssignees, .setResponse, .setPrivateNote, .setInMyDay,
                 .loadShareProjects, .shareToSpace, .dismissShareRefusal, .acceptMerge, .dismissMerge,
                 .dismissMergeRefusal, .confirmMove, .dismissMove, .confirmBring, .linkOnlyForMe, .dismissBring:
                return nil
            }
        }
    }

    // MARK: - Properties
    let kind: ItemKind
    /// The key of the item on the calendar, which a write does not change.
    let key: String
    let itemId: String
    /// The tenant the details are read from and written to; `nil` for the person's own.
    let spaceId: String?
    let store: Store
    nonisolated var id: ObjectIdentifier { ObjectIdentifier(self) }

    // MARK: - Published Properties
    @Published private var typed: [Field: String] = [:]
    @Published private(set) var isClosed = false
    /// What each field with a typed text showed when its person began to type, after a write of it the text written.
    private var shown: [Field: String] = [:]
    /// The texts on their way to the shared details.
    private var sent: [Field: String] = [:]
    private var waiting: [ItemDetailsAction] = []
    /// The text whose change the shared details were told last, which a question is then about.
    private var asked: Field?
    private var isAsking = false
    /// How many changes of who is invited wait to be told which occurrences they are for.
    private var askedOccurrences = 0
    private var isTelling = false
    /// The session ended: nothing is written, asked or told any more.
    private var isAbandoned = false
    /// Whom the event is about to invite; it goes on after its popover closed until the people are saved.
    private(set) var inviting: CalendarInviting?
    @Published private(set) var isPickingInvitees = false
    /// What of the move its page was last told: the move, and whether another question stands before it.
    private var published: (move: ItemMoveView, askingScope: Bool) = (ItemMoveView(), false)
    /// The page of the editor was left, so nobody asks its questions any more.
    var isLeft = false
    /// How many places show the details of this editor; the last one that goes away retires it.
    var holders = 0
    private let asker: any CalendarAsking
    /// The page that shows the item, while there is one.
    weak var board: CalendarBoard?
    private var following: AnyCancellable?
    private var observing: Task<Void, Never>?

    // MARK: - Init
    init(
        kind: ItemKind, key: String, itemId: String? = nil, spaceId: String? = nil,
        model: any ItemDetailsScreenModel, board: CalendarBoard? = nil, asker: (any CalendarAsking)? = nil
    ) {
        self.kind = kind
        self.key = key
        self.itemId = itemId ?? key
        self.spaceId = spaceId
        self.board = board
        self.asker = asker ?? CalendarAlerts()
        store = Store(model)
        following = store.$state.sink { [weak self] state in
            self?.settle(state)
            self?.tell(state)
            if state.askingScope { self?.ask() } else { self?.sendWaiting() }
            self?.publish(state)
        }
        observing = Task { [store, weak self] in await store.observe { self?.handle($0) } }
    }

    deinit { observing?.cancel() }

    // MARK: - Text
    func text(_ field: Field) -> String { typed[field] ?? stored(field) }

    func binding(_ field: Field) -> Binding<String> {
        Binding(get: { self.text(field) }, set: { self.type($0, into: field) })
    }

    private func type(_ text: String, into field: Field) {
        guard text != self.text(field) else { return }
        if typed[field] == nil { shown[field] = self.text(field) }
        typed[field] = text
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
        guard !isAbandoned, let text = typed[field] else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let isEmptied = field == .title && trimmed.isEmpty
        guard !isEmptied, trimmed != sent[field] ?? stored(field) else {
            if isEmptied || sent[field] == nil { typed[field] = nil }
            return
        }
        // The shared details ignore a change the person may no longer make, so the loss of the text is told here.
        let current = store.currentState
        guard !current.readOnly, !current.bindingReadOnly else {
            typed[field] = nil
            if current.bindingReadOnly {
                tellBindingRefused { $0.tell($0.store.currentState) }
            } else {
                tell(.rejected) { $0.tell($0.store.currentState) }
            }
            return
        }
        let held = stored(field, in: store.currentState)
        let before = sent[field] == nil ? shown[field].flatMap { $0 == held ? nil : $0 } : nil
        sent[field] = trimmed
        shown[field] = trimmed
        switch field {
        case .title: enqueue(.setTitle(trimmed, shown: before))
        case .place: enqueue(.setPlace(trimmed, shown: before))
        case .url: enqueue(.setUrl(trimmed, shown: before))
        case .notes: enqueue(.setDescription(trimmed, shown: before))
        }
    }

    /// Lets go of a text the details now hold, and of every sent one when a change was refused.
    private func settle(_ state: ItemDetailsState) {
        let isRefused = state.notice != nil || state.bindingRefused
        for (field, text) in sent where isRefused || stored(field, in: state) == text {
            sent[field] = nil
            if typed[field]?.trimmingCharacters(in: .whitespacesAndNewlines) == text { typed[field] = nil }
        }
    }

    private func drop(_ field: Field) {
        sent[field] = nil
        typed[field] = nil
    }

    /// Writes everything typed.
    func commitAll() { Field.allCases.forEach(commit) }

    /// The popover closed: everything typed is written.
    func close() {
        commitAll()
        endInviting()
        isClosed = true
    }

    /// The session ended: what was typed is forgotten, and what is asked or told leaves the screen.
    func abandon() {
        isAbandoned = true
        isClosed = true
        typed = [:]
        waiting = []
        inviting = nil
        isPickingInvitees = false
        following = nil
        observing?.cancel()
        asker.withdraw()
    }

    /// Whether a field holds what was typed and is not known to be stored.
    var hasTyped: Bool { !typed.isEmpty }

    /// Whether something waits for an answer of the person.
    var isWaitingForPerson: Bool {
        guard !isAbandoned else { return false }
        let state = store.currentState
        return state.askingScope || askedOccurrences > 0 || state.notice != nil || state.bindingRefused || isTelling
            || state.move.isQuestion
    }

    /// Whether something is still to be written, asked or told.
    var isBusy: Bool {
        guard !isAbandoned else { return false }
        // While a move is prepared the server works alone and nothing waits for the editor.
        return !waiting.isEmpty || store.currentState.saving || store.currentState.move.isBeingMade || isWaitingForPerson
            || inviting.map { $0.isSaving || !isPickingInvitees } ?? false
    }

    // MARK: - Move
    /// The move the editor's page asks about, once the desk or the page is told it changed.
    private func publish(_ state: ItemDetailsState) {
        guard state.move != published.move || state.askingScope != published.askingScope else { return }
        published = (state.move, state.askingScope)
        // The store holds the new state only after its publisher sent it.
        Task { [weak self] in self?.board?.findAsking() }
    }

    /// Nobody is left to ask about the move: it is taken down, which moves nothing.
    func dismissMoveQuestion() {
        guard !isAbandoned, store.currentState.move.isQuestion else { return }
        store.send(.dismissMove)
    }

    // MARK: - Changes
    /// Makes a change after what was typed before it.
    func send(_ action: ItemDetailsAction) {
        guard !isAbandoned else { return }
        commitAll()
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
            guard let self, !isAbandoned else { return }
            isAsking = false
            answer(scope)
        }
    }

    /// Changes who is invited; for a repeating meeting the person first says whether to this event only.
    func change(_ change: CalendarAttendanceChange) {
        guard store.currentState.attendance?.changeAsksOccurrence == true else {
            send(change.action(onlyOccurrence: false))
            return
        }
        askedOccurrences += 1
        asker.askOccurrence(near: board?.window) { [weak self] onlyOccurrence in
            guard let self, !isAbandoned else { return }
            askedOccurrences -= 1
            onlyOccurrence.map { self.send(change.action(onlyOccurrence: $0)) }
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
        if state.bindingRefused {
            tellBindingRefused { editor in
                // Dismissing takes a notice of a failure away too, so one that came meanwhile is told first.
                guard let notice = editor.store.currentState.notice else {
                    editor.store.send(.dismissNotice)
                    return
                }
                editor.tell(notice.kind) { $0.store.send(.dismissNotice) }
            }
            return
        }
        guard let notice = state.notice else { return }
        tell(notice.kind) { editor in
            let current = editor.store.currentState
            // Another refusal that came meanwhile was not told yet.
            guard current.notice == notice else {
                editor.tell(current)
                return
            }
            // Dismissing takes both away, so an untold one of the binding is told first.
            if current.bindingRefused {
                editor.tellBindingRefused { $0.store.send(.dismissNotice) }
            } else {
                editor.store.send(.dismissNotice)
            }
        }
    }

    private func tell(_ failure: FailureKind?, done: @escaping @MainActor (CalendarEditor) -> Void) {
        say({ $0.tell(failure, near: $1, done: $2) }, done: done)
    }

    private func tellBindingRefused(done: @escaping @MainActor (CalendarEditor) -> Void) {
        say({ $0.tellBindingRefused(near: $1, done: $2) }, done: done)
    }

    /// Shows one message at a time.
    private func say(
        _ message: (any CalendarAsking, NSWindow?, @escaping @MainActor () -> Void) -> Void,
        done: @escaping @MainActor (CalendarEditor) -> Void
    ) {
        guard !isTelling else { return }
        isTelling = true
        message(asker, board?.window) { [weak self] in
            guard let self, !isAbandoned else { return }
            isTelling = false
            done(self)
        }
    }

    private func handle(_ effect: ItemDetailsEffect) {
        switch effect {
        // An event that went into a space through a merge has another id there.
        case .deleted, .sharedToSpace:
            leaveDetails()
        case .moved(let id, _):
            // The calendar reads again and finds the item in its new tenant; a stored occurrence of a repeating task
            // has a new id there.
            if kind == .task, id != itemId { leaveDetails() }
        case .showPerson(let personId):
            board?.isOpen = false
            board?.open(.collectionItem(id: personId, databaseKey: "people", spaceId: spaceId), nil)
        }
    }

    private func leaveDetails() {
        // An editor that is only kept for its last write has nothing on screen to close.
        guard !isClosed else { return }
        board?.isOpen = false
        board?.selection = nil
    }
}

// MARK: - Inviting
extension CalendarEditor {

    /// Opens the choice of people to invite; one that closed while its people are being saved opens again instead.
    func beginInviting(_ model: @autoclosure () -> any InviteePickerScreenModel) {
        guard !isPickingInvitees else { return }
        guard inviting == nil else {
            isPickingInvitees = true
            return
        }
        inviting = CalendarInviting(model: model()) { [weak self] invitees, mailboxId in
            guard let self, !isAbandoned else { return }
            inviting = nil
            isPickingInvitees = false
            change(.invite(invitees, mailboxId: mailboxId))
        }
        isPickingInvitees = true
    }

    /// The choice closed. People that are being saved are invited all the same, and a refusal is told, because the
    /// popover that would show it is gone.
    func endInviting() {
        guard isPickingInvitees else { return }
        isPickingInvitees = false
        guard let picker = inviting, picker.isSaving else {
            inviting = nil
            return
        }
        Task { [weak self] in
            while self?.inviting === picker, picker.isSaving || self?.isTelling == true {
                guard (try? await Task.sleep(for: .milliseconds(100))) != nil else { return }
            }
            // Without a refusal the confirmed people arrive, which ends it; a choice that opened again shows its own.
            guard let self, inviting === picker, !isPickingInvitees,
                  let failure = picker.store.currentState.notice
            else { return }
            inviting = nil
            // A refusal of a change that came meanwhile is told after this one.
            tell(failure) { $0.tell($0.store.currentState) }
        }
    }
}

// MARK: - Board
extension CalendarBoard {

    /// Begins the editing of `item`, or goes on with it.
    func editor(for item: CalendarItem, models: any ScreenModelFactory) -> CalendarEditor {
        if let known = desk.editor(for: item.key, in: self, spaceId: item.spaceId) { return known }
        let kind: ItemKind = item.isTask ? .task : .event
        let editor = CalendarEditor(
            kind: kind, key: item.key, itemId: item.id, spaceId: item.spaceId,
            model: models.content(in: item.spaceId).makeItemDetails(kind: kind, itemId: item.id), board: self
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
