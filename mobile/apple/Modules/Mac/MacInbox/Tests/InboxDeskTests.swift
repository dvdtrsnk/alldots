import CoreKit
@testable import MacInbox
import MacKit
import XCTest

/// The way through the Inbox: what is selected, what a decision does and that nothing typed is lost.
@MainActor
final class InboxDeskTests: XCTestCase {

    // MARK: - Properties
    private let inbox = ScriptedInboxScreenModel(state: .loading)
    private let day = ScriptedJournalScreenModel(
        state: JournalState(
            phase: .content,
            selection: JournalSelection(kind: .day, start: "2026-12-22"),
            today: "2026-12-22"
        )
    )
    private let capture = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
    private var desk: InboxDesk?
    private var observing: [Task<Void, Never>] = []

    // MARK: - Set up
    override func tearDown() async throws {
        observing.forEach { $0.cancel() }
        desk = nil
    }

    /// The desk of `cards`; `answer` is the state the model is in as soon as it was sent an action.
    private func makeDesk(
        _ cards: [InboxCard],
        answer: @escaping (InboxAction) -> InboxState? = { _ in nil }
    ) async throws -> InboxDesk {
        let models = ScriptedScreenModelFactory()
        models.inbox = { [inbox] in AnsweringInboxModel(scripted: inbox, answer: answer) }
        models.journal = { [day] _ in day }
        models.inboxCapture = { [capture] in capture }
        let desk = InboxDesk(models: models, work: InboxWork())
        self.desk = desk
        observing = [Task { await desk.inbox.observe() }, Task { await desk.day.observe() }]
        try await eventually { self.inbox.observations == 1 && self.day.observations == 1 }
        inbox.publish(.content(InboxContent(cards: cards)))
        try await eventually { desk.content?.cards == cards }
        return desk
    }

    private let cards = ["a", "b", "c"].map { InboxSamples.task($0, name: $0) }

    // MARK: - Shared projects
    func testWhatWasCreatedOpensInTheTenantTheEffectNames() async throws {
        let models = ScriptedScreenModelFactory()
        models.inbox = { [inbox] in inbox }
        models.journal = { [day] _ in day }
        models.inboxCapture = { [capture] in capture }
        let page = try ShownPage(MacInboxPages.view(for: .inbox, models: models))
        defer { page.close() }
        await page.until { self.inbox.observations > 0 && self.day.observations > 0 }
        for (spaceId, index) in [("s", 0), (nil, 1)] as [(String?, Int)] {
            inbox.emit(.openItem(databaseKey: "tasks", itemId: "t", spaceId: spaceId))
            day.emit(.openItem(itemId: "d", databaseKey: "tasks", spaceId: spaceId))
            await page.until { page.shell.calls.count >= (index + 1) * 2 }
        }
        let opened = [("s" as String?), nil].flatMap { spaceId in
            ["t", "d"].map { id in
                RecordingMacNavigator.Call.open(.item(id: id, databaseKey: "tasks", spaceId: spaceId), .peek)
            }
        }
        XCTAssertEqual(Set(page.shell.calls.map { "\($0)" }), Set(opened.map { "\($0)" }))
        XCTAssertEqual(page.shell.calls.count, opened.count)
    }

    // MARK: - Selecting
    func testTheFirstCardIsSelectedAndAsksForWhatItsFieldsOffer() async throws {
        let desk = try await makeDesk(cards)
        XCTAssertEqual(desk.selection, .card("a"))
        XCTAssertEqual(inbox.actions, [.show(cardId: "a")])
        XCTAssertFalse(desk.isDetailOpen)
    }

    func testTheKeysMoveOverTheListedRowsAndStopAtTheEnds() async throws {
        let desk = try await makeDesk(cards)
        let rows: [InboxRowID] = [.card("a"), .card("b"), .card("c")]
        desk.move(1, in: rows)
        XCTAssertEqual(desk.selection, .card("b"))
        desk.move(-5, in: rows)
        XCTAssertEqual(desk.selection, .card("a"))
        desk.move(.max / 2, in: rows)
        XCTAssertEqual(desk.selection, .card("c"))
    }

    func testARequestOfSempComesFirstWhateverTheOrderOfTheStack() async throws {
        let desk = try await makeDesk([cards[0], InboxSamples.approval("s")])
        XCTAssertEqual(desk.selection, .card("s"))
        XCTAssertEqual(desk.position?.index, 1)
        XCTAssertEqual(desk.position?.count, 2)
    }

    // MARK: - Deciding
    func testADecisionSelectsTheNextCardAndAsksWhatWasCreated() async throws {
        let desk = try await makeDesk(cards)
        desk.select(.card("b"))
        desk.decide(approve: true)
        XCTAssertTrue(inbox.actions.contains(.decide(cardId: "b", approve: true)))
        XCTAssertNil(desk.outcome)

        inbox.publish(.content(InboxContent(cards: cards, busy: true)))
        inbox.publish(.content(InboxContent(cards: [cards[0], cards[2]], handled: 1, canUndo: true)))
        try await eventually { desk.selection == .card("c") }
        XCTAssertEqual(
            desk.outcome,
            InboxDesk.Outcome(id: "b", title: "b", isApproved: true, canOpen: false, canUndo: true)
        )
        XCTAssertTrue(inbox.actions.contains(.findResult(cardId: "b")))

        let result = InboxResult(label: "b", databaseKey: "tasks", itemId: "t")
        inbox.publish(
            .content(InboxContent(cards: [cards[0], cards[2]], handled: 1, canUndo: true, result: result))
        )
        try await eventually { desk.outcome?.canOpen == true }
        desk.openResult()
        XCTAssertEqual(inbox.actions.last, .openResult)
        XCTAssertNil(desk.outcome)
    }

    func testTheLastCardGivesWayToTheOneAboveItAndThenToNothing() async throws {
        let desk = try await makeDesk(cards)
        desk.select(.card("c"))
        inbox.publish(.content(InboxContent(cards: [cards[0], cards[1]])))
        try await eventually { desk.selection == .card("b") }
        inbox.publish(.content(InboxContent()))
        try await eventually { desk.selection == nil }
        XCTAssertNil(desk.card)
    }

    func testAnUndoneDecisionSelectsItsCardAgain() async throws {
        let desk = try await makeDesk(cards)
        desk.decide(approve: false)
        inbox.publish(.content(InboxContent(cards: [cards[1], cards[2]], dropped: 1, canUndo: true)))
        try await eventually { desk.selection == .card("b") }
        desk.undo()
        XCTAssertEqual(inbox.actions.last, .undo)
        XCTAssertTrue(desk.isUndoing)

        inbox.publish(.content(InboxContent(cards: [cards[1], cards[2]], dropped: 1, canUndo: true, busy: true)))
        try await eventually { desk.content?.busy == true }
        inbox.publish(.content(InboxContent(cards: [cards[1], cards[2]])))
        try await eventually { !desk.isUndoing }
        XCTAssertEqual(desk.selection, .card("b"), "The card is not listed yet")
        inbox.publish(.content(InboxContent(cards: cards)))
        try await eventually { desk.selection == .card("a") }
    }

    func testARefusedDecisionHasNoOutcomeAndTheNextOneCounts() async throws {
        let desk = try await makeDesk(cards)
        desk.decide(approve: true)
        inbox.publish(.content(InboxContent(cards: cards, busy: true)))
        try await eventually { desk.content?.busy == true }
        inbox.publish(.content(InboxContent(cards: cards, problem: .decision)))
        try await eventually { desk.content?.problem == .decision }
        XCTAssertNil(desk.outcome)
        XCTAssertNil(desk.deciding)

        desk.decide(approve: false)
        inbox.publish(.content(InboxContent(cards: [cards[1], cards[2]], dropped: 1, canUndo: true)))
        try await eventually { desk.outcome != nil }
        XCTAssertEqual(desk.outcome?.isApproved, false)
    }

    func testAStateFromBeforeADecisionOrAnUndoDoesNotEndIt() async throws {
        let desk = try await makeDesk(cards) { [cards] action in
            switch action {
            case .decide, .undo: .content(InboxContent(cards: cards, canUndo: true, busy: true))
            default: nil
            }
        }
        // Still queued when the decision is sent.
        inbox.publish(.content(InboxContent(cards: cards, canUndo: true)))
        desk.decide(approve: true)
        XCTAssertEqual(desk.content?.busy, true)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNotNil(desk.deciding)
        inbox.publish(.content(InboxContent(cards: [cards[1], cards[2]], handled: 1, canUndo: true)))
        try await eventually { desk.outcome?.id == "a" }

        desk.undo()
        inbox.publish(.content(InboxContent(cards: cards, handled: 1, canUndo: true, problem: .undo)))
        try await eventually { !desk.isUndoing }
        XCTAssertEqual(desk.content?.problem, .undo)
    }

    func testACardThatLacksAValueIsNotApprovedAndItsFieldGetsTheKeyboard() async throws {
        let desk = try await makeDesk([InboxSamples.task("a", missing: true)])
        desk.decide(approve: true)
        XCTAssertEqual(desk.wantedField, "name")
        XCTAssertFalse(inbox.actions.contains(.decide(cardId: "a", approve: true)))
        desk.decide(approve: false)
        XCTAssertEqual(inbox.actions.last, .decide(cardId: "a", approve: false))
    }

    func testAKeyAsksBeforeItApprovesARequestOfSempAndApprovesACardAtOnce() async throws {
        let desk = try await makeDesk([InboxSamples.approval("s"), cards[0]])
        desk.approveWithKey()
        try await eventually { desk.confirming?.id == "s" }
        XCTAssertFalse(inbox.actions.contains(.decide(cardId: "s", approve: true)))
        desk.decide(approve: true, cardId: "s")
        XCTAssertEqual(inbox.actions.last, .decide(cardId: "s", approve: true))
        desk.confirming = nil
        desk.select(.card("a"))
        desk.approveWithKey()
        XCTAssertNil(desk.confirming)
        XCTAssertEqual(inbox.actions.last, .decide(cardId: "a", approve: true))
    }

    func testNothingIsDecidedWhileADecisionIsOnItsWay() async throws {
        let desk = try await makeDesk(cards)
        inbox.publish(.content(InboxContent(cards: cards, canUndo: true, busy: true)))
        try await eventually { desk.content?.busy == true }
        let sent = inbox.actions.count
        desk.decide(approve: true)
        desk.undo()
        XCTAssertEqual(inbox.actions.count, sent)
    }

    // MARK: - Drafts
    func testWhatIsTypedIsSentBeforeTheDecisionAndBeforeAnotherCardIsShown() async throws {
        let desk = try await makeDesk(cards)
        let field = cards[0].groups[0].fields[0]
        desk.drafts.write("typed", in: field, of: "a")
        desk.decide(approve: true)
        let typed = try XCTUnwrap(inbox.actions.firstIndex(of: .setText(cardId: "a", key: "name", text: "typed")))
        let decided = try XCTUnwrap(inbox.actions.firstIndex(of: .decide(cardId: "a", approve: true)))
        XCTAssertLessThan(typed, decided)

        desk.drafts.write("other", in: field, of: "a")
        desk.select(.card("b"))
        XCTAssertTrue(inbox.actions.contains(.setText(cardId: "a", key: "name", text: "other")))
        XCTAssertEqual(desk.drafts.text(of: field, in: "a"), "a")
    }

    // MARK: - Filter
    func testAFilterShowsOneKindAndEndsWithItsLastCard() async throws {
        let desk = try await makeDesk(cards + [InboxSamples.approval("s")])
        XCTAssertEqual(desk.kinds.map(\.type), [.task, .approval])
        XCTAssertEqual(desk.kinds.map(\.count), [3, 1])
        desk.show(kind: .task)
        XCTAssertEqual(desk.selection, .card("a"))
        XCTAssertEqual(desk.sections.flatMap(\.rows).map(\.id), [.card("a"), .card("b"), .card("c")])
        inbox.publish(.content(InboxContent(cards: [InboxSamples.approval("s")])))
        try await eventually { desk.filter == nil && desk.selection == .card("s") }
    }

    // MARK: - Captured today
    func testACapturedItemThatIsGoneHandsOverToTheCards() async throws {
        let desk = try await makeDesk(cards)
        var state = day.state
        state.inbox = [JournalInboxItem(id: "i", text: "Waiting", status: .waiting)]
        day.publish(state)
        try await eventually { desk.captured.count == 1 }
        desk.select(.item("i"))
        XCTAssertEqual(desk.item?.id, "i")
        state.inbox = []
        day.publish(state)
        try await eventually { desk.selection == .card("a") }
    }

    func testTheCardOfACapturedItemTakesItsSelectionOver() async throws {
        let desk = try await makeDesk(cards)
        var state = day.state
        state.inbox = [JournalInboxItem(id: "i", text: "Computed", status: .pending)]
        day.publish(state)
        try await eventually { desk.captured.count == 1 }
        desk.select(.item("i"))
        inbox.publish(.content(InboxContent(cards: cards + [InboxSamples.task("new", itemId: "i")])))
        try await eventually { desk.selection == .card("new") }
    }

    func testTheTextOfACapturedItemSurvivesItsCardAndAPopoverThatWasLeft() async throws {
        let desk = try await makeDesk(cards)
        var state = day.state
        state.inbox = [
            JournalInboxItem(id: "i", text: "Tpyo", status: .pending), JournalInboxItem(id: "w", status: .waiting)
        ]
        day.publish(state)
        try await eventually { desk.captured.count == 2 }
        desk.edit(.item("w"))
        XCTAssertNil(desk.editing, "It has no id the server knows")
        desk.select(.item("i"))
        desk.edit(.item("i"))
        let edit = try XCTUnwrap(desk.editing)
        desk.write("Typo", in: edit)
        inbox.publish(.content(InboxContent(cards: cards + [InboxSamples.task("new", itemId: "i", text: "Tpyo")])))
        try await eventually { desk.selection == .card("new") }
        XCTAssertEqual(desk.editing?.itemId, "i")
        desk.editing = nil
        desk.edit(.card("new"))
        XCTAssertEqual(desk.draft(of: try XCTUnwrap(desk.editing)), "Typo")
        desk.end(edit, saving: "Typo")
        XCTAssertEqual(capture.actions, [.editText(itemId: "i", text: "Typo", stored: "Tpyo")])
        XCTAssertNil(desk.editing)
    }

    func testAnItemThatIsDeletedTakesItsDraftWithIt() async throws {
        let desk = try await makeDesk(cards)
        desk.write("Typo", in: InboxDesk.SourceEdit(itemId: "i", original: "Tpyo", hasAttachments: false))
        desk.delete(JournalInboxItem(id: "i", text: "Tpyo", status: .pending))
        XCTAssertEqual(capture.actions, [.deleteItem(itemId: "i")])
        XCTAssertTrue(desk.writing.isEmpty)
    }

    func testAPictureAttachedToTheSelectedRowIsFetched() async throws {
        let desk = try await makeDesk([InboxSamples.task("a")])
        let photo = InboxAttachment(id: "photo", mediaType: "image/png")
        inbox.publish(.content(InboxContent(cards: [InboxSamples.task("a", attachments: [photo])])))
        let opened = InboxAction.openAttachment(cardId: "a", attachmentId: "photo")
        try await eventually { self.inbox.actions.contains(opened) }
        XCTAssertEqual(desk.shownAttachments?.files, [photo])
    }
}

/// A model that is in its next state when `send` returns, as the shared ViewModel is.
@MainActor
private final class AnsweringInboxModel: ScreenModel {

    // MARK: - Properties
    private let scripted: ScriptedInboxScreenModel
    private let answer: (InboxAction) -> InboxState?
    var state: InboxState { scripted.state }

    // MARK: - Init
    init(scripted: ScriptedInboxScreenModel, answer: @escaping (InboxAction) -> InboxState?) {
        self.scripted = scripted
        self.answer = answer
    }

    // MARK: - ScreenModel
    func states() -> AsyncStream<InboxState> { scripted.states() }

    func effects() -> AsyncStream<InboxEffect> { scripted.effects() }

    func send(_ action: InboxAction) {
        scripted.send(action)
        if let state = answer(action) { scripted.publish(state) }
    }
}
