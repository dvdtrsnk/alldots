import AppKit
import Combine
import CoreKit
import MacKit

/// The store of the details of a task or an event with what the person is typing into their fields. A typed text
/// reaches the shared model when its field is left or the details go away. A change of an occurrence of a repeating
/// event that the shared model holds back is asked about, also when the details are already closed; the field keeps the
/// typed text while the question is open and after it was cancelled.
@MainActor
final class ItemDetailsSession: ObservableObject {

    // MARK: - Field
    enum Field: CaseIterable, Hashable {

        case title, place

        var value: KeyPath<ItemDetailsState, String> {
            switch self {
            case .title: \.title
            case .place: \.place
            }
        }

        func edit(_ text: String) -> ItemDetailsAction {
            switch self {
            case .title: .setTitle(text)
            case .place: .setPlace(text)
            }
        }
    }

    /// Asks whether a change is for this event only or for the later ones too, and answers nil when it was cancelled.
    typealias ScopeQuestion = @MainActor () async -> CalendarChangeScope?

    // MARK: - Properties
    let store: ItemDetailsStore
    /// The typed texts the shared model does not hold yet.
    @Published private(set) var drafts: [Field: String] = [:]
    /// Set by a skip to the next date until the date moves, so that its refusal is explained in its own words.
    @Published var isSkipping = false
    private let ask: ScopeQuestion
    /// The field whose change waits for the answer.
    private var waiting: Field?
    private var isAsking = false
    private var isLeaving = false
    private var isDeleted = false
    private var observations: Set<AnyCancellable> = []

    // MARK: - Init
    init(_ model: any ItemDetailsScreenModel, ask: @escaping ScopeQuestion = ScopeAlert.ask) {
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

    func type(_ text: String, into field: Field) { drafts[field] = text }

    /// Sends the text typed into `field`, which was just left, when it changed.
    func leave(_ field: Field) {
        if submit(field) { askScope() }
    }

    /// Drops what was typed into `field`.
    func cancel(_ field: Field) { drafts[field] = nil }

    /// Sends `action`. A change also closes the notice of an earlier one that failed, which would otherwise read as the
    /// answer to this one.
    func send(_ action: ItemDetailsAction) {
        if store.currentState.notice != nil, action.isChange { store.send(.dismissNotice) }
        store.send(action)
    }

    // MARK: - Leaving
    /// The details go away: what is still typed is sent, and the store lives on until that is written. Answers whether
    /// something was sent.
    @discardableResult
    func finish() -> Bool {
        guard !isDeleted else { return false }
        isLeaving = true
        let sends = !drafts.isEmpty
        if !submitAll() { askScope() }
        Task { [self] in
            let following = Task { await store.observe() }
            while isAsking || store.currentState.saving { try? await Task.sleep(for: .milliseconds(100)) }
            following.cancel()
        }
        return sends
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

    /// Sends every typed change in turn and tells whether all of them were written; it stops at one that is held back.
    func submitAll() -> Bool { Field.allCases.allSatisfy { !submit($0) } }

    /// Sends the text typed into `field` when it differs from the shared model's and tells whether the model holds it
    /// back to ask whom it is for.
    func submit(_ field: Field) -> Bool {
        if waiting == field { return true }
        guard !isDeleted else { return false }
        guard let typed = drafts[field] else { return false }
        guard typed != store.currentState[keyPath: field.value] else {
            drafts[field] = nil
            return false
        }
        send(field.edit(typed))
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
            let scope = await ask()
            isAsking = false
            store.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
            let field = waiting
            waiting = nil
            guard scope != nil else { return }
            if let field { drafts[field] = nil }
            if isLeaving, !submitAll() { askScope() }
        }
    }
}

/// The question the system Calendar asks too, as a sheet of the window or, without one, on its own.
enum ScopeAlert {

    @MainActor
    static func ask() async -> CalendarChangeScope? {
        let alert = NSAlert()
        alert.messageText = String(localized: "details.scope.title", bundle: .module)
        alert.informativeText = String(localized: "details.scope.message", bundle: .module)
        alert.addButton(withTitle: String(localized: "details.scope.thisEvent", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.futureEvents", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.cancel", bundle: .module))
        // A popover's window goes away with the popover, so the sheet belongs to the window under it.
        let window = NSApp.mainWindow
        let answer = if let window, window.attachedSheet == nil {
            await alert.beginSheetModal(for: window)
        } else {
            alert.runModal()
        }
        switch answer {
        case .alertFirstButtonReturn: return .thisEvent
        case .alertSecondButtonReturn: return .futureEvents
        default: return nil
        }
    }
}

private extension ItemDetailsAction {

    /// Whether the action writes something, unlike one that only reads or shows.
    var isChange: Bool {
        switch self {
        case .retry, .dismissNotice, .loadChoices, .searchProjects, .loadSubtasks, .openPerson, .cancelScope: false
        case .setTitle, .toggleDone, .skip, .setDescription, .setPlace, .setFlagged, .setReminder, .setDate, .setTimed,
             .setEnded, .setTimeFrom, .setTimeTo, .setAllDay, .setRepeat, .setRepeatRule, .skipOccurrence, .setHabit,
             .setSeriesEnd, .applyScope, .selectProject, .togglePerson, .removeFile, .unlink, .relink, .setStart,
             .setEnd, .setAlert, .setTravel, .setUrl, .selectCalendar, .delete, .deleteFollowing, .answerAttendance,
             .invite, .removeAttendee, .addSubtask, .toggleSubtask: true
        }
    }
}
