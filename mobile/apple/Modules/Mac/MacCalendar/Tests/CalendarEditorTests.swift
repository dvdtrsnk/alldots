import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class CalendarEditorTests: XCTestCase {

    private let asker = ScriptedCalendarAsking()

    private func details(asking: Bool = false, notice: Failed? = nil, saving: Bool = false) -> ItemDetailsState {
        ItemDetailsState(
            phase: .content, kind: .event, title: "Lunch", notice: notice, repeating: true, askingScope: asking,
            saving: saving
        )
    }

    private func editor(asking: Bool = false) -> (CalendarEditor, ScriptedItemDetailsScreenModel) {
        let model = ScriptedItemDetailsScreenModel(state: details(asking: asking))
        return (CalendarEditor(kind: .event, key: "k", model: model, asker: asker), model)
    }

    private func publish(
        _ state: ItemDetailsState, by model: ScriptedItemDetailsScreenModel, to editor: CalendarEditor
    ) async {
        while model.observations == 0 { await Task.yield() }
        model.publish(state)
        while editor.store.state != state { await Task.yield() }
    }

    func testAnotherChangeWritesWhatWasTypedFirst() {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = " Dinner "
        editor.send(.setAllDay(true))
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .setAllDay(true)])
    }

    func testChangesWaitWhileARepeatingEventAsksWhichOccurrencesTheyAreFor() {
        let (editor, model) = editor(asking: true)
        editor.binding(.place).wrappedValue = "Prague"
        editor.close()
        XCTAssertEqual(model.actions, [])
    }

    func testAnEmptiedTitleAndAnUnchangedPlaceAreNotWritten() {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "  "
        editor.binding(.place).wrappedValue = ""
        editor.close()
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(editor.text(.title), "Lunch")
    }

    func testAWrittenTextStaysInItsFieldUntilTheDetailsHaveIt() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        XCTAssertEqual(editor.text(.title), "Dinner")
        // The field hands its text back when it loses the focus.
        editor.binding(.title).wrappedValue = "Dinner"
        editor.send(.setAllDay(true))
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .setAllDay(true)])
        while model.observations == 0 { await Task.yield() }
        for title in ["Dinner", "Renamed elsewhere"] {
            model.publish(ItemDetailsState(phase: .content, kind: .event, title: title))
            while editor.store.state.title != title { await Task.yield() }
        }
        XCTAssertEqual(editor.text(.title), "Renamed elsewhere")
        XCTAssertEqual(model.actions.count, 2)
    }

    func testAQuestionIsAskedWithoutAPageAndItsAnswerLetsTheNextChangeGo() async {
        let (editor, model) = editor()
        await publish(details(asking: true), by: model, to: editor)
        editor.binding(.place).wrappedValue = "Prague"
        editor.close()
        XCTAssertEqual(asker.answers.count, 1)
        XCTAssertEqual(model.actions, [])
        await publish(details(), by: model, to: editor)
        asker.answers[0](.futureEvents)
        XCTAssertEqual(model.actions, [.setPlace("Prague"), .applyScope(.futureEvents)])
    }

    func testACancelledChangeShowsTheStoredTextAgain() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        await publish(details(asking: true), by: model, to: editor)
        XCTAssertEqual(editor.text(.title), "Dinner")
        model.publish(details())
        asker.answers[0](nil)
        XCTAssertEqual(editor.text(.title), "Lunch")
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .cancelScope])
    }

    func testQuittingAsksOnTheSpotAndNotInASheet() async {
        let (editor, model) = editor()
        await publish(details(asking: true), by: model, to: editor)
        let answered = details()
        asker.scopeNow = {
            model.publish(answered)
            return .thisEvent
        }
        editor.stopAsking()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.finishNow()
        XCTAssertEqual(model.actions, [.applyScope(.thisEvent), .setTitle("Dinner")])
        XCTAssertEqual(asker.answers.count, 1, "Only the sheet from before the app quit")
    }

    func testARefusalIsToldOnceAndDismissed() async {
        let (editor, model) = editor()
        await publish(details(notice: Failed(kind: .rejected)), by: model, to: editor)
        XCTAssertEqual(asker.told, [.rejected])
        asker.done[0]()
        XCTAssertEqual(model.actions, [.dismissNotice])
    }

    func testAClosedEditorIsKeptUntilItsWriteIsAnsweredAndTheRefusalTold() async throws {
        let desk = CalendarDesk()
        let (editor, model) = editor()
        await publish(details(saving: true), by: model, to: editor)
        desk.keep(editor)
        desk.retire(editor)
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(desk.editors.count, 1)
        await publish(details(notice: Failed(kind: .rejected)), by: model, to: editor)
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(desk.editors.count, 1)
        await publish(details(), by: model, to: editor)
        for _ in 0..<300 where !desk.editors.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(desk.editors.count, 0)
    }

    func testLeavingThePageWritesWhatIsTypedInTheDetailsAndInTheFormOfANewItem() {
        let desk = CalendarDesk()
        let calendar = ScriptedCalendarScreenModel(
            state: CalendarState(phase: .content, selectedDay: "2026-12-21", today: "2026-12-21")
        )
        let board = CalendarBoard(place: MacCalendarPlace(), model: calendar, desk: desk)
        let model = ScriptedItemDetailsScreenModel(state: details())
        let form = ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: "2026-12-21"))
        let editor = CalendarEditor(kind: .event, key: "k", model: model, board: board, asker: asker)
        desk.keep(editor)
        editor.binding(.title).wrappedValue = "Dinner"
        board.draft = CalendarDraft(day: board.day, endDay: board.day)
        board.openDraft()
        board.newItem = CalendarNewItem(model: form)
        board.newItem?.title = "Trip"
        desk.leave(board)
        XCTAssertEqual(model.actions, [.setTitle("Dinner")])
        XCTAssertNil(desk.editor(for: "k", in: board))
        XCTAssertEqual(desk.editors.count, 1)
        guard case .create(let draft)? = form.actions.last else { return XCTFail("The form was not handed over") }
        XCTAssertEqual(draft.title, "Trip")
        XCTAssertEqual(desk.forms.count, 1)
    }
}

/// Collects the questions; the test answers them.
@MainActor
private final class ScriptedCalendarAsking: CalendarAsking {

    private(set) var answers: [@MainActor (CalendarChangeScope?) -> Void] = []
    var scopeNow: @MainActor () -> CalendarChangeScope? = { nil }
    private(set) var told: [FailureKind?] = []
    private(set) var done: [@MainActor () -> Void] = []

    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void) {
        answers.append(answer)
    }

    func askScopeNow() -> CalendarChangeScope? { scopeNow() }

    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        told.append(failure)
        self.done.append(done)
    }
}
