import CoreKit
import XCTest

@testable import TasksFeature

final class ItemDetailsViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .loading))
        let viewModel = ItemDetailsViewModel(model: model)
        XCTAssertEqual(viewModel.state.phase, .loading)
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        defer { observer.cancel() }
        model.publish(ItemDetailsState(phase: .content, title: "Odeslat fakturu"))
        try await eventually { viewModel.state.title == "Odeslat fakturu" }
        model.publish(ItemDetailsState(phase: .failure(.notFound)))
        try await eventually { viewModel.state.phase == .failure(.notFound) }
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testAWriteOnItsWayIsTheOneTheModelSaysRunsNow() {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content))
        let viewModel = ItemDetailsViewModel(model: model)

        XCTAssertFalse(viewModel.isWriting)
        var writing = ItemDetailsState(phase: .content)
        writing.saving = true
        model.publish(writing)
        XCTAssertTrue(viewModel.isWriting)
        model.publish(ItemDetailsState(phase: .content))
        XCTAssertFalse(viewModel.isWriting)
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content))
        let viewModel = ItemDetailsViewModel(model: model)
        let actions: [ItemDetailsAction] = [
            .retry, .dismissNotice, .loadChoices, .searchProjects("par"), .setTitle("A"), .toggleDone,
            .setDescription("B"), .setPlace("C"),
            .setFlagged(true), .setReminder(.alarm), .setDate("2026-10-16"), .setDate(nil), .setTimed(true),
            .setEnded(false),
            .setTimeFrom("09:00"), .setTimeTo("10:00"), .setAllDay(true), .setRepeat(.weekly),
            .setHabit(true), .setHabit(false), .selectProject("p1"), .selectProject(nil), .togglePerson("u1"),
            .removeFile("f1"), .unlink(.project), .relink(.people), .delete,
            .answerAttendance(.accept, onlyOccurrence: false), .answerAttendance(.tentative, onlyOccurrence: true),
            .invite([Invitee(address: "eva@x.test", name: nil, personId: nil)], onlyOccurrence: true, mailboxId: "m1"),
            .removeAttendee(address: "petr@x.test", onlyOccurrence: false), .openPerson("p1"),
            .setAssignees(["u1", "u3"]), .setAssignees([]),
            .setAlert(15), .setAlert(nil), .setTravel(30), .setTravel(nil),
            .setResponse(.declined), .setResponse(nil), .setPrivateNote("Mine"),
            .setInMyDay(true), .setInMyDay(false)
        ]
        actions.forEach(viewModel.send)
        XCTAssertEqual(model.actions, actions)
    }

    @MainActor
    func testTheDeletedEffectClosesTheSheetOnce() async throws {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content))
        let viewModel = ItemDetailsViewModel(model: model)
        XCTAssertFalse(viewModel.deleted)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.deleted)
        try await eventually { viewModel.deleted }
        XCTAssertTrue(viewModel.deleted)
    }

    @MainActor
    func testADeletedEffectRaisedBeforeObservationIsStillApplied() async throws {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content), effects: [.deleted])
        let viewModel = ItemDetailsViewModel(model: model)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.deleted }
        XCTAssertTrue(viewModel.deleted)
    }

    @MainActor
    func testAnAttendeesPersonOpensThroughTheRouterOnce() async throws {
        let model = ScriptedItemDetailsScreenModel(
            state: ItemDetailsState(phase: .content),
            effects: [.showPerson(personId: "p1")]
        )
        let router = RouterSpy()
        let viewModel = ItemDetailsViewModel(model: model, router: router)
        XCTAssertTrue(viewModel.opensPeople)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.people == ["p1"] }
        model.emit(.showPerson(personId: "p2"))
        try await eventually { router.people == ["p1", "p2"] }
        XCTAssertFalse(viewModel.deleted)
    }

    @MainActor
    func testAnEventSharedToASpaceOpensThroughTheRouterOnce() async throws {
        let model = ScriptedItemDetailsScreenModel(
            state: ItemDetailsState(phase: .content, kind: .event),
            effects: [.sharedToSpace(spaceId: "s1", eventId: "e2")]
        )
        let router = RouterSpy()
        let viewModel = ItemDetailsViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.sharedEvents == ["s1/e2"] }
        model.emit(.sharedToSpace(spaceId: "s1", eventId: "e3"))
        try await eventually { router.sharedEvents == ["s1/e2", "s1/e3"] }
        XCTAssertFalse(viewModel.deleted)
    }

    @MainActor
    func testAMoveIsToldToTheRouterOnceWithTheSheetsOwnKindAndId() async throws {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content, kind: .event))
        let router = RouterSpy()
        let viewModel = ItemDetailsViewModel(model: model, router: router, kind: .event, sheetId: "e1@2026-10-16")
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.moved(itemId: "stored", spaceId: "s1"))
        try await eventually { !router.moves.isEmpty }
        XCTAssertEqual(router.moves, ["event e1@2026-10-16 stored s1"])
    }

    @MainActor
    func testATypedTitleIsSentOnceAndStaysAfterARefusedMove() async throws {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content, title: "Old"))
        let viewModel = ItemDetailsViewModel(model: model, router: RouterSpy())
        viewModel.type("New", into: .title)
        viewModel.leave(.title)
        viewModel.leave(.title)
        XCTAssertEqual(model.actions, [.setTitle("New", shown: nil)])
        var refused = ItemDetailsState(phase: .content, title: "New")
        refused.move = ItemMoveView(refusal: .readOnly)
        model.publish(refused)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.state.move.refusal == .readOnly }
        XCTAssertEqual(viewModel.text(.title), "New")
        XCTAssertEqual(model.actions, [.setTitle("New", shown: nil)])
    }

    @MainActor
    func testWithoutARouterAttendeesDoNotOpen() {
        let viewModel = ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: ItemDetailsState()))
        XCTAssertFalse(viewModel.opensPeople)
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedItemDetailsScreenModel?
        var viewModel: ItemDetailsViewModel?
        do {
            let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState())
            weakModel = model
            viewModel = ItemDetailsViewModel(model: model)
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    @MainActor
    func testClosingSendsTheTypedTitleAndClosesWhenNothingAsks() {
        let model = ScopeAskingModel(asksScope: false)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Porada", into: .title)
        XCTAssertTrue(viewModel.finish())
        XCTAssertEqual(model.actions, [.setTitle("Porada")])
        XCTAssertEqual(viewModel.text(.title), "Porada")
        XCTAssertEqual(viewModel.state.title, "Porada")
        XCTAssertTrue(viewModel.drafts.isEmpty)
        XCTAssertTrue(viewModel.finish())
        XCTAssertEqual(model.actions, [.setTitle("Porada")])
    }

    @MainActor
    func testATextTypedWhileTheItemWasChangedElsewhereSaysWhatItsFieldShowed() {
        let model = ScriptedItemDetailsScreenModel(
            state: ItemDetailsState(phase: .content, kind: .event, title: "Schůzka", place: "Praha")
        )
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Por", into: .title)
        viewModel.type("Brno", into: .place)
        model.publish(ItemDetailsState(phase: .content, kind: .event, title: "Schůze", place: "Praha"))
        viewModel.type("Porada", into: .title)
        viewModel.leave(.title)
        viewModel.leave(.place)
        XCTAssertEqual(model.actions, [.setTitle("Porada", shown: "Schůzka"), .setPlace("Brno")])
    }

    @MainActor
    func testTheTypedPrivateNoteIsSentWhenItsFieldIsLeftAndNotWhenItIsTheStoredOne() {
        let model = ScriptedItemDetailsScreenModel(
            state: ItemDetailsState(phase: .content, kind: .event, inSpace: true, privateNote: "Stored")
        )
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Stored", into: .privateNote)
        viewModel.leave(.privateNote)
        XCTAssertTrue(model.actions.isEmpty)

        viewModel.type("Bring the model", into: .privateNote)
        XCTAssertEqual(viewModel.text(.privateNote), "Bring the model")
        viewModel.leave(.privateNote)
        XCTAssertEqual(model.actions, [.setPrivateNote("Bring the model")])
        XCTAssertTrue(viewModel.drafts.isEmpty)
    }

    @MainActor
    func testTextTypedAsTheStoredOneIsNotSent() {
        let model = ScopeAskingModel(asksScope: true)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Schůzka", into: .title)
        XCTAssertTrue(viewModel.finish())
        XCTAssertTrue(model.actions.isEmpty)
        XCTAssertTrue(viewModel.drafts.isEmpty)
    }

    @MainActor
    func testClosingWithATypedChangeOfARepeatingEventWaitsForTheScopeAndThenCloses() {
        for scope in [CalendarChangeScope.thisEvent, .futureEvents] {
            let model = ScopeAskingModel(asksScope: true)
            let viewModel = ItemDetailsViewModel(model: model)
            viewModel.type("Brno", into: .place)
            XCTAssertFalse(viewModel.finish())
            XCTAssertEqual(viewModel.text(.place), "Brno", "The field keeps the typed text while it asks")
            XCTAssertTrue(viewModel.answerScope(scope))
            XCTAssertEqual(model.actions, [.setPlace("Brno"), .applyScope(scope)])
            XCTAssertEqual(viewModel.text(.place), "Brno")
            XCTAssertTrue(viewModel.drafts.isEmpty)
        }
    }

    @MainActor
    func testACancelledScopeKeepsTheSheetOpenWithTheTypedText() {
        let model = ScopeAskingModel(asksScope: true)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Porada", into: .title)
        XCTAssertFalse(viewModel.finish())
        XCTAssertFalse(viewModel.answerScope(nil))
        XCTAssertEqual(model.actions, [.setTitle("Porada"), .cancelScope])
        XCTAssertEqual(model.state.title, "Schůzka")
        XCTAssertEqual(viewModel.text(.title), "Porada", "Cancel keeps what the person typed")

        // Closing again asks again, and an answer then writes and closes.
        XCTAssertFalse(viewModel.finish())
        XCTAssertTrue(viewModel.answerScope(.thisEvent))
        XCTAssertEqual(model.actions, [.setTitle("Porada"), .cancelScope, .setTitle("Porada"), .applyScope(.thisEvent)])
        XCTAssertEqual(viewModel.text(.title), "Porada")
        XCTAssertTrue(viewModel.drafts.isEmpty)
    }

    @MainActor
    func testLeavingAFieldAsksWithoutClosingAndKeepsTheTextUntilAnswered() {
        let model = ScopeAskingModel(asksScope: true)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Porada", into: .title)
        viewModel.leave(.title)
        // Leaving it again while it asks does not send the held change again.
        viewModel.leave(.title)
        XCTAssertEqual(model.actions, [.setTitle("Porada")])
        XCTAssertEqual(viewModel.text(.title), "Porada")
        XCTAssertFalse(viewModel.answerScope(.futureEvents))
        XCTAssertEqual(model.actions, [.setTitle("Porada"), .applyScope(.futureEvents)])
        XCTAssertEqual(viewModel.text(.title), "Porada")
    }

    @MainActor
    func testEachTypedChangeIsAskedAboutInTurnBeforeTheSheetCloses() {
        let model = ScopeAskingModel(asksScope: true)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.type("Porada", into: .title)
        viewModel.type("Brno", into: .place)
        XCTAssertFalse(viewModel.finish())
        XCTAssertFalse(viewModel.answerScope(.thisEvent))
        XCTAssertEqual(viewModel.text(.place), "Brno")
        XCTAssertTrue(viewModel.answerScope(.thisEvent))
        XCTAssertEqual(
            model.actions,
            [.setTitle("Porada"), .applyScope(.thisEvent), .setPlace("Brno"), .applyScope(.thisEvent)]
        )
    }

    @MainActor
    func testAScopeAskedWhileEditingDoesNotCloseTheSheet() {
        let model = ScopeAskingModel(asksScope: true)
        let viewModel = ItemDetailsViewModel(model: model)
        viewModel.send(.setTimeFrom("10:00"))
        XCTAssertFalse(viewModel.answerScope(.thisEvent))
        viewModel.type("Porada", into: .title)
        XCTAssertFalse(viewModel.finish())
        XCTAssertTrue(viewModel.answerScope(.thisEvent))
        XCTAssertFalse(viewModel.answerScope(.thisEvent))
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}

/// The people the sheet asked the app to open.
@MainActor
private final class RouterSpy: ItemDetailsRouting {

    // MARK: - Properties
    private(set) var people: [String] = []
    private(set) var sharedEvents: [String] = []
    private(set) var moves: [String] = []

    // MARK: - Methods
    func itemMoved(kind: ItemKind, sheetId: String, itemId: String, spaceId: String?) {
        moves.append("\(kind) \(sheetId) \(itemId) \(spaceId ?? "-")")
    }

    func showPerson(personId: String) {
        people.append(personId)
    }

    func showSharedEvent(spaceId: String, eventId: String) {
        sharedEvents.append("\(spaceId)/\(eventId)")
    }
}

/// A screen model that, like the shared ViewModel of an occurrence of a repeating event, holds back a title, place or
/// time change to ask whom it is for, writes it once answered and drops it on Cancel.
@MainActor
private final class ScopeAskingModel: ItemDetailsScreenModel {

    // MARK: - Properties
    private(set) var state = ItemDetailsState(phase: .content, title: "Schůzka", place: "Praha")
    private(set) var actions: [ItemDetailsAction] = []
    private let asksScope: Bool
    private var held: ItemDetailsAction?

    // MARK: - Init
    init(asksScope: Bool) {
        self.asksScope = asksScope
    }

    // MARK: - Methods
    func states() -> AsyncStream<ItemDetailsState> {
        AsyncStream { $0.yield(state) }
    }

    func effects() -> AsyncStream<ItemDetailsEffect> {
        AsyncStream { _ in }
    }

    func send(_ action: ItemDetailsAction) {
        actions.append(action)
        switch action {
        case .setTitle, .setPlace, .setTimeFrom:
            if asksScope {
                held = action
                state.askingScope = true
            } else {
                write(action)
            }
        case .applyScope:
            held.map(write)
            held = nil
            state.askingScope = false
        case .cancelScope:
            held = nil
            state.askingScope = false
        default: break
        }
    }

    private func write(_ action: ItemDetailsAction) {
        switch action {
        case .setTitle(let title, _): state.title = title
        case .setPlace(let place, _): state.place = place
        default: break
        }
    }
}
