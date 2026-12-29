import Combine
import CoreKit
import Foundation

/// Thin adapter between the Podrobnosti sheet and its shared screen model: republishes the state, forwards intents,
/// tells the sheet when its item was deleted and opens an attendee's person, or the event a space now holds in place of
/// the personal one, through the router. It owns the model;
/// releasing it closes the shared ViewModel.
@MainActor
final class ItemDetailsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ItemDetailsScreenModel
    /// `nil` where the sheet has no stack to open a person on; attendees then do not open.
    private let router: (any ItemDetailsRouting)?
    /// What the sheet was opened for: its router is told of a move by both.
    private let kind: ItemKind
    private let sheetId: String

    // MARK: - Published Properties
    @Published private(set) var state: ItemDetailsState
    /// `true` once the item went to the trash, which closes the sheet.
    @Published private(set) var deleted = false

    /// Text typed into a field that the shared state does not hold yet. A change the shared ViewModel holds back to ask
    /// whom it is for stays here while it asks, and after a cancelled question, so the field keeps showing it.
    @Published private(set) var drafts: [Field: String] = [:]

    // MARK: - Properties
    /// What each field with a draft showed when its person began to type.
    private var shown: [Field: String] = [:]
    /// Set while the sheet waits for the answer to `askingScope` before it closes.
    private var closesAfterScope = false
    /// The field whose change waits for the answer to `askingScope`.
    private var waiting: Field?

    // MARK: - Init
    init(
        model: any ItemDetailsScreenModel,
        router: (any ItemDetailsRouting)? = nil,
        kind: ItemKind = .task,
        sheetId: String = ""
    ) {
        self.model = model
        self.router = router
        self.kind = kind
        self.sheetId = sheetId
        state = model.state
    }

    /// Whether an attendee with a person opens that person.
    var opensPeople: Bool { router != nil }

    // MARK: - Methods
    /// Applies shared state and effects until the sheet's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: ItemDetailsAction) {
        model.send(action)
    }

    /// Whether a write of the sheet is on its way, as the shared state says now.
    var isWriting: Bool { model.state.saving }

    /// The text `field` shows: what the person typed and has not had written yet, else what the shared state holds.
    func text(_ field: Field) -> String {
        drafts[field] ?? state[keyPath: field.value]
    }

    func type(_ text: String, into field: Field) {
        if drafts[field] == nil { shown[field] = self.text(field) }
        drafts[field] = text
    }

    /// Sends the text typed into `field`, which was just left, when it changed.
    func leave(_ field: Field) {
        _ = submit(field)
    }

    /// Sends the text still typed in the fields and tells whether the sheet may close now. It may not while the shared
    /// ViewModel asks whom a change of a repeating event is for; `answerScope(_:)` then tells whether it closes.
    func finish() -> Bool {
        closesAfterScope = !submitAll()
        return !closesAfterScope
    }

    /// Answers whom the waiting change is for, `nil` dropping it, and tells whether the sheet closes now: it does when
    /// the change came from closing it, was not cancelled and no other typed change asks in turn. A cancelled change
    /// stays typed in its field, so the person can change it or ask again.
    func answerScope(_ scope: CalendarChangeScope?) -> Bool {
        model.send(scope.map(ItemDetailsAction.applyScope) ?? .cancelScope)
        let field = waiting
        waiting = nil
        guard let scope else {
            closesAfterScope = false
            return false
        }
        if let field { written(field) }
        guard closesAfterScope else { return false }
        closesAfterScope = !submitAll()
        return !closesAfterScope
    }
}

// MARK: - Field
extension ItemDetailsViewModel {

    /// A field whose typed text reaches the shared ViewModel only when it is left or the sheet is closed.
    enum Field: CaseIterable, Hashable {
        case title
        case place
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
}

// MARK: - Private
private extension ItemDetailsViewModel {

    /// Sends every typed change in turn and tells whether all of them were written; it stops at one held back to ask
    /// whom it is for.
    func submitAll() -> Bool {
        Field.allCases.allSatisfy { !submit($0) }
    }

    /// Sends the text typed into `field` when it differs from the shared state, and tells whether the shared ViewModel
    /// holds it back to ask whom it is for. The shared state is read here rather than from `state`, which follows it
    /// only on the next turn.
    func submit(_ field: Field) -> Bool {
        if waiting == field { return true }
        guard let typed = drafts[field] else { return false }
        let current = model.state[keyPath: field.value]
        guard typed != current else {
            drafts[field] = nil
            return false
        }
        model.send(field.edit(typed, shown: shown[field].flatMap { $0 == current ? nil : $0 }))
        guard model.state.askingScope else {
            written(field)
            return false
        }
        waiting = field
        return true
    }

    /// Lets `field` show the shared state again once its typed text went to it. The shared state is taken over at
    /// once rather than on the next turn, so the field does not show the old text in between.
    func written(_ field: Field) {
        state = model.state
        drafts[field] = nil
    }

    func route(_ effect: ItemDetailsEffect) {
        switch effect {
        case .deleted: deleted = true
        case .showPerson(let personId): router?.showPerson(personId: personId)
        case .sharedToSpace(let spaceId, let eventId): router?.showSharedEvent(spaceId: spaceId, eventId: eventId)
        case .moved(let itemId, let spaceId):
            router?.itemMoved(kind: kind, sheetId: sheetId, itemId: itemId, spaceId: spaceId)
        }
    }
}
