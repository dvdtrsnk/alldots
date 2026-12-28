import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

/// What becomes of the form of a new item when something else takes its place.
@MainActor
final class CalendarNewItemHandOverTests: XCTestCase {

    // MARK: - Properties
    private let today = CalDay(year: 2026, month: 12, day: 22)
    private var defaults = UserDefaults()

    override func setUp() async throws {
        let name = "CalendarNewItemHandOverTests"
        defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
    }

    // MARK: - Leaving
    func testAFormLeftWithATitleIsCreatedAndAnEmptyOneIsDropped() {
        let (board, _) = board()
        let create = { () -> ScriptedNewItemScreenModel in
            let model = ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: self.today.key))
            board.create(on: self.today, minutes: 600)
            board.newItem = CalendarNewItem(model: model)
            return model
        }
        let empty = create()
        board.leaveNewItem()
        XCTAssertEqual(empty.actions, [])
        XCTAssertNil(board.draft)
        let named = create()
        board.newItem?.title = " Lunch "
        board.leaveNewItem()
        guard case .create(let draft)? = named.actions.last else { return XCTFail("nothing was created") }
        XCTAssertEqual(draft.title, "Lunch")
        XCTAssertEqual([draft.startMinutes, draft.endMinutes], [600, 660])
    }

    func testARefusedFormOpensAgainWithItsTextAfterTheOneThatIsOpen() async {
        let (board, _) = board()
        let model = ScriptedNewItemScreenModel(state: NewItemState(phase: .failed(.unavailable), defaultDay: today.key))
        board.create(on: today, minutes: 600)
        let refused = CalendarNewItem(model: model)
        refused.title = "Lunch"
        board.newItem = refused
        board.leaveNewItem()
        board.create(on: today + 1, minutes: 700)
        XCTAssertNil(board.newItem, "another event begins with an empty form")
        board.reopenRefused()
        XCTAssertNil(board.newItem)
        board.dropNewItem()
        XCTAssertTrue(board.newItem === refused)
        XCTAssertEqual(board.draft?.day, today)
        XCTAssertTrue(board.isDraftOpen)
    }

    func testAnItemCreatedByAFormThatWasLeftDoesNotCloseTheOneOpenNow() {
        let (board, _) = board()
        board.create(on: today, minutes: 600)
        let left = CalendarNewItem(
            model: ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: today.key))
        )
        left.title = "Lunch"
        board.newItem = left
        board.leaveNewItem()
        board.create(on: today + 1, minutes: 700)
        board.created("id", by: left)
        XCTAssertTrue(board.isDraftOpen)
        XCTAssertEqual(board.draft?.day, today + 1)
        XCTAssertNil(board.selection)
    }

    func testAnotherNewItemOrViewCreatesTheOneThatHasATitle() {
        let ways: [(name: String, go: @MainActor (CalendarBoard) -> Void)] = [
            ("another item", { $0.create(on: self.today + 1, minutes: 700) }),
            ("a drawn item", { $0.draw(CalendarDraft(day: self.today + 1, endDay: self.today + 1)) }),
            ("another view", { $0.show(.month) }),
            ("the list of a day", { $0.list(self.today) })
        ]
        for way in ways {
            let (board, _) = board()
            let (form, model) = open(on: board, title: "Lunch")
            way.go(board)
            XCTAssertEqual(creations(of: model), 1, way.name)
            XCTAssertNil(board.newItem, way.name)
            XCTAssertTrue(board.sentItems.first === form, way.name)
        }
    }

    func testAnotherNewItemKeepsTheOneThatIsBeingCreated() {
        let (board, _) = board()
        let (form, model) = open(on: board, title: "Lunch", phase: .saving)
        board.create(on: today + 1, minutes: 700)
        XCTAssertTrue(board.sentItems.first === form)
        XCTAssertEqual(creations(of: model), 0, "It was sent before")
        XCTAssertEqual(board.draft?.day, today + 1)
    }

    func testCancelAndEscapeDropWhatWasTyped() {
        for isEscape in [true, false] {
            let (board, _) = board()
            let (_, model) = open(on: board, title: "Lunch")
            if isEscape { XCTAssertTrue(board.handle(MacKeyPress(.escape))) } else { board.dropNewItem() }
            XCTAssertEqual(model.actions, [])
            XCTAssertNil(board.newItem)
            XCTAssertNil(board.draft)
            XCTAssertFalse(board.isDraftOpen)
            XCTAssertEqual(board.sentItems.count, 0)
        }
    }

    func testCancelCannotTakeBackAnItemThatIsBeingCreated() {
        let (board, _) = board()
        let (form, _) = open(on: board, title: "Lunch", phase: .saving)
        board.dropNewItem()
        XCTAssertTrue(board.sentItems.first === form)
        XCTAssertNil(board.draft)
    }

    // MARK: - Created
    func testAnItemCreatedByAFormThatWasLeftIsSelectedOnlyWhenNothingNewerIs() {
        let selecting = { @MainActor (board: CalendarBoard) in
            board.selection = CalendarBoard.Selection(key: "other", id: "other", day: self.today)
        }
        let drawing = { @MainActor (board: CalendarBoard) in
            board.draw(CalendarDraft(day: self.today + 1, endDay: self.today + 1))
        }
        let cases: [(then: @MainActor (CalendarBoard) -> Void, selected: String?, draftDay: CalDay?)] = [
            ({ _ in }, "made", nil), (selecting, "other", today), (drawing, nil, today + 1)
        ]
        for (index, one) in cases.enumerated() {
            let (board, _) = board()
            let (form, _) = open(on: board, title: "Lunch")
            board.leaveNewItem()
            one.then(board)
            board.created("made", by: form)
            XCTAssertEqual(board.selection?.id, one.selected, "\(index)")
            XCTAssertEqual(board.draft?.day, one.draftDay, "\(index)")
            XCTAssertEqual(board.sentItems.count, 0)
        }
    }
}

// MARK: - Helpers
private extension CalendarNewItemHandOverTests {

    func board() -> (CalendarBoard, ScriptedCalendarScreenModel) {
        let model = ScriptedCalendarScreenModel(state: CalendarState(
            phase: .content, selectedDay: today.key, today: today.key, nowMinutes: 600, timezone: "Europe/Prague"
        ))
        let board = CalendarBoard(
            place: MacCalendarPlace(mode: .week), model: model, defaults: defaults, desk: CalendarDesk()
        )
        return (board, model)
    }

    /// Opens a form as the popover does.
    func open(
        on board: CalendarBoard, title: String, phase: NewItemPhase = .editing
    ) -> (CalendarNewItem, ScriptedNewItemScreenModel) {
        let model = ScriptedNewItemScreenModel(state: NewItemState(phase: phase, defaultDay: today.key))
        let form = CalendarNewItem(model: model)
        form.title = title
        board.create(on: today, minutes: 600)
        board.newItem = form
        return (form, model)
    }

    func creations(of model: ScriptedNewItemScreenModel) -> Int {
        model.actions.filter { if case .create = $0 { true } else { false } }.count
    }
}
