import AppKit
import Combine
import CoreKit
import MacKit

/// The store of the details of a task or an event with what the person is typing into their fields. A typed text
/// reaches the shared model when its field is left or the details go away. A change of an occurrence of a repeating
/// event that the shared model holds back is asked about, also when the details are already closed; the field keeps the
/// typed text while the question is open and, as long as the details are shown, after it was cancelled.
@MainActor
final class ItemDetailsSession: ObservableObject {

    // MARK: - Field
    enum Field: CaseIterable, Hashable {

        case title, place
        /// The person's own note on an event of a shared project.
        case privateNote

        var value: KeyPath<ItemDetailsState, String> {
            switch self {
            case .title: \.title
            case .place: \.place
            case .privateNote: \.privateNote
            }
        }

        /// `shown` is what the field showed when typing began, when the item holds something else by now.
        func edit(_ text: String, shown: String?) -> ItemDetailsAction {
            switch self {
            case .title: .setTitle(text, shown: shown)
            case .place: .setPlace(text, shown: shown)
            case .privateNote: .setPrivateNote(text)
            }
        }
    }

    /// Asks over a window whether a change is for this event only or for the later ones too, and answers nil when it
    /// was cancelled.
    typealias ScopeQuestion = @MainActor (NSWindow?) async -> CalendarChangeScope?

    // MARK: - Properties
    let store: ItemDetailsStore
    /// The window that shows the details, or showed them last.
    weak var window: NSWindow?
    /// The typed texts the shared model does not hold yet.
    @Published private(set) var drafts: [Field: String] = [:]
    /// What each field with a draft showed when its person began to type.
    private var shown: [Field: String] = [:]
    /// Set by a skip to the next date until the date moves or something else is changed, so that its refusal is
    /// explained in its own words.
    @Published private(set) var isSkipping = false
    private let ask: ScopeQuestion
    /// The field whose change waits for the answer.
    private var waiting: Field?
    private var isAsking = false
    private var isLeaving = false
    /// The app is about to end; the details are still shown and go on when the person stays.
    private var isEnding = false
    private var isDeleted = false
    private var observations: Set<AnyCancellable> = []

    // MARK: - Init
    init(_ model: any ItemDetailsScreenModel, ask: @escaping ScopeQuestion = ScopeAlert.ask(over:)) {
        store = ScreenStore(model)
        self.ask = ask
        store.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }.store(in: &observations)
        store.$state.map(\.askingScope).removeDuplicates().filter { $0 }
            .sink { [weak self] _ in self?.askScope() }
            .store(in: &observations)
        store.$state.map(\.date).removeDuplicates().dropFirst()
            .sink { [weak self] _ in self?.isSkipping = false }
            .store(in: &observations)
    }

    // MARK: - Fields
    /// The text `field` shows: what the person typed and has not had written yet, else what the shared model holds.
    func text(_ field: Field) -> String { drafts[field] ?? store.currentState[keyPath: field.value] }

    func type(_ text: String, into field: Field) {
        if drafts[field] == nil { shown[field] = self.text(field) }
        drafts[field] = text
    }

    /// Sends the text typed into `field`, which was just left, when it changed.
    func leave(_ field: Field) {
        if submit(field) { askScope() }
    }

    /// Drops what was typed into `field`.
    func cancel(_ field: Field) { drafts[field] = nil }

    /// Sends `action`. A change also closes the notice of an earlier one that failed, which would otherwise read as the
    /// answer to this one.
    func send(_ action: ItemDetailsAction) {
        if action.isChange {
            isSkipping = action == .skipOccurrence
            if store.currentState.notice != nil { store.send(.dismissNotice) }
        }
        store.send(action)
    }

    /// Sends the note as it is after each change, `shown` being the one it was typed over when the item has another.
    /// The notice of a change that failed stays while the person writes on. The editor can hand over its last change
    /// after the details went away; they then live on until it is written.
    func write(note: String, shown: String? = nil) {
        guard !isDeleted else { return }
        store.send(.setDescription(note, shown: shown))
        if isLeaving { linger() }
    }

    // MARK: - Leaving
    /// The details go away: what is still typed is sent, and the store lives on until that is written.
    func finish() {
        guard !isDeleted else { return }
        isLeaving = true
        if !submitAll() { askScope() }
        linger()
    }

    /// The app ends or the person signs out: what is still typed is sent and waited for, while the details stay.
    func save() {
        guard !isDeleted else { return }
        isEnding = true
        if !submitAll() { askScope() }
        let kept = keep()
        Task {
            await kept.value
            isEnding = false
        }
    }

    /// The details are on screen again.
    func resume() { isLeaving = false }

    /// The item was deleted: nothing typed is written to it any more.
    func discard() {
        isDeleted = true
        drafts = [:]
    }
}

// MARK: - Private
private extension ItemDetailsSession {

    /// Keeps the session and its store, which nobody shows any more, until every write is answered.
    func linger() {
        let following = Task { await store.observe() }
        let kept = keep()
        Task {
            await kept.value
            following.cancel()
        }
    }

    /// The end of the app waits for the writes, too.
    func keep() -> Task<Void, Never> {
        MacPageWork.shared.keep(
            while: {
                let state = self.store.currentState
                return self.isAsking || state.askingScope || state.saving || state.move.isBeingMade
                    || state.bring?.phase == .bringing
            },
            isRefused: {
                let state = self.store.currentState
                return state.notice != nil || state.bindingRefused || state.move.isRefused
            }
        )
    }

    /// Sends every typed change in turn, or those after `last`, and tells whether all of them were written; it stops at
    /// one that is held back.
    func submitAll(after last: Field? = nil) -> Bool {
        let fields = last.map { last in Array(Field.allCases.drop { $0 != last }.dropFirst()) } ?? Field.allCases
        return fields.allSatisfy { !submit($0) }
    }

    /// Sends the text typed into `field` when it differs from the shared model's and tells whether the model holds it
    /// back to ask whom it is for.
    func submit(_ field: Field) -> Bool {
        if waiting == field { return true }
        guard !isDeleted else { return false }
        guard let typed = drafts[field] else { return false }
        let current = store.currentState[keyPath: field.value]
        guard typed != current else {
            drafts[field] = nil
            return false
        }
        send(field.edit(typed, shown: shown[field].flatMap { $0 == current ? nil : $0 }))
        guard store.currentState.askingScope else {
            drafts[field] = nil
            return false
        }
        waiting = field
        return true
    }

    func askScope() {
        guard !isAsking else { return }
        isAsking = true
        Task { [self] in
            let scope = await ask(window)
            isAsking = false
            store.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
            let field = waiting
            waiting = nil
            if let field, scope != nil || isLeaving { drafts[field] = nil }
            // A cancelled change is not sent again, and those that waited behind it still go.
            if isLeaving || isEnding, !submitAll(after: scope == nil ? field : nil) { askScope() }
        }
    }
}

private extension ItemDetailsAction {

    /// Whether the action writes something, unlike one that only reads or shows.
    var isChange: Bool {
        switch self {
        case .retry, .dismissNotice, .loadChoices, .searchProjects, .searchOwnPeople, .loadSubtasks, .openPerson, .cancelScope,
             .loadShareProjects, .dismissShareRefusal, .dismissMergeRefusal, .dismissMove, .dismissBring: false
        case .setTitle, .toggleDone, .skip, .setDescription, .setPlace, .setFlagged, .setReminder, .setDate, .setTimed,
             .setEnded, .setTimeFrom, .setTimeTo, .setAllDay, .setRepeat, .setRepeatRule, .skipOccurrence, .setHabit,
             .setSeriesEnd, .applyScope, .selectProject, .togglePerson, .removeFile, .unlink, .relink, .setStart,
             .setEnd, .setAlert, .setTravel, .setUrl, .selectCalendar, .delete, .deleteFollowing, .answerAttendance,
             .invite, .removeAttendee, .addSubtask, .toggleSubtask, .setAssignees, .setResponse, .setPrivateNote,
             .setInMyDay, .shareToSpace, .acceptMerge, .dismissMerge, .confirmMove, .confirmBring, .linkOnlyForMe: true
        }
    }
}
