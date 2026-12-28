import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

/// What the calendar still has to write when the app quits, the person signs out or the session ends.
@MainActor
final class CalendarDeskTests: XCTestCase {

    // MARK: - Properties
    private let day = CalDay(year: 2026, month: 12, day: 22)
    private let asker = ScriptedCalendarAsking()
    private var defaults = UserDefaults()

    override func setUp() async throws {
        let name = "CalendarDeskTests"
        defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
    }

    // MARK: - Finishing
    func testThereIsNothingToFinishUntilSomethingIsTyped() {
        let (desk, board) = page()
        let (editor, _) = editor(on: desk, board: board)
        XCTAssertFalse(desk.hasWork)
        editor.binding(.title).wrappedValue = "Dinner"
        XCTAssertTrue(desk.hasWork)
    }

    func testFinishingWritesWhatIsTypedAndWaitsForItWithThePageStillOpen() async {
        let (desk, board) = page()
        let (editor, model) = editor(on: desk, board: board)
        editor.binding(.title).wrappedValue = "Dinner"
        await wait { model.observations > 0 }
        model.publish(details(isSaving: true))
        let finishing = Task { await desk.finish() }
        await wait { !model.actions.isEmpty }
        XCTAssertEqual(model.actions, [.setTitle("Dinner")])
        XCTAssertTrue(desk.hasWork)
        XCTAssertFalse(editor.isClosed)
        model.publish(details(title: "Dinner"))
        let isDone = await finishing.value
        XCTAssertTrue(isDone)
        await wait { !desk.hasWork }
    }

    func testAQuestionIsWaitedForLongerThanTheServer() async {
        let (desk, board) = page(patience: .zero)
        let (_, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        model.publish(details(isAsking: true))
        await wait { self.asker.answers.count == 1 }
        var isDone: Bool?
        let finishing = Task { isDone = await desk.finish() }
        try? await Task.sleep(for: .milliseconds(350))
        // Without patience only an open question can hold it, and that one does not end the wait.
        XCTAssertNil(isDone)
        model.publish(details(isSaving: true))
        await finishing.value
        XCTAssertEqual(isDone, true)
    }

    func testANewItemWithATitleIsCreatedAndARefusalKeepsTheApp() async {
        let (desk, board) = page()
        let model = ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: day.key))
        board.create(on: day, minutes: 600)
        board.newItem = CalendarNewItem(model: model)
        XCTAssertFalse(desk.hasWork)
        board.newItem?.title = "Trip"
        XCTAssertTrue(desk.hasWork)
        let finishing = Task { await desk.finish() }
        await wait { !model.actions.isEmpty }
        model.publish(NewItemState(phase: .failed(.unavailable), defaultDay: day.key))
        let isDone = await finishing.value
        XCTAssertFalse(isDone)
        XCTAssertEqual(board.sentItems.first?.title, "Trip")
    }

    // MARK: - Moving to another project
    func testAnItemThatMovedToAnotherTenantGetsANewEditorAndTheOldOneStillWritesWhatWasTyped() {
        let (desk, board) = page()
        let (old, model) = editor(on: desk, board: board)
        old.binding(.title).wrappedValue = "Dinner"
        XCTAssertTrue(desk.editor(for: "k", in: board) === old)
        XCTAssertNil(desk.editor(for: "k", in: board, spaceId: "s"))
        desk.release(old)
        XCTAssertEqual(model.actions, [.setTitle("Dinner")])
    }

    func testAClosedPopoverIsKeptWhileItsMoveAsksAndCancellingChangesNothing() async {
        let (desk, board) = page()
        let (editor, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        var asks = details()
        asks.move = ItemMoveView(failure: .unavailable)
        model.publish(asks)
        await wait { board.asking === editor }
        desk.release(editor)
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(board.asking === editor)
        XCTAssertTrue(desk.hasWork)
        XCTAssertEqual(model.actions, [])
        model.publish(details())
        await wait { board.asking == nil && !desk.hasWork }
    }

    func testAClosedPopoverIsLetGoWhileItsMoveIsOnlyPrepared() async {
        let (desk, board) = page()
        let (editor, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        var preparing = details()
        preparing.move = ItemMoveView(preparing: true)
        model.publish(preparing)
        await wait { editor.store.state.move.preparing }
        desk.release(editor)
        await wait { !desk.hasWork }
    }

    func testAQuestionWithoutACalendarPageIsDismissedAndTheAppCanEnd() async {
        let (desk, board) = page()
        let (_, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        var asks = details()
        asks.move = ItemMoveView(failure: .unavailable)
        model.publish(asks)
        await wait { board.asking != nil }
        desk.leave(board)
        await wait { model.actions.contains(.dismissMove) }
        let finishing = Task { await desk.finish() }
        model.publish(details())
        let isDone = await finishing.value
        XCTAssertTrue(isDone)
    }

    // MARK: - End of the session
    func testNothingIsWrittenAskedOrToldAfterTheSessionEnded() async throws {
        let (desk, board) = page()
        let (editor, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        model.publish(details(isAsking: true))
        await wait { self.asker.answers.count == 1 }
        editor.binding(.title).wrappedValue = "Dinner"
        let form = ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: day.key))
        board.create(on: day, minutes: 600)
        board.newItem = CalendarNewItem(model: form)
        board.newItem?.title = "Trip"
        desk.sessionEnded()
        XCTAssertFalse(desk.hasWork)
        XCTAssertEqual(asker.withdrawals, 1)
        asker.answers[0](.thisEvent)
        desk.release(editor)
        desk.leave(board)
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(form.actions, [])
        XCTAssertNil(board.newItem)
        XCTAssertEqual(desk.forms.count, 0)
    }

    func testNothingIsWaitedForAfterTheSessionEnded() async {
        let (desk, board) = page()
        let form = CalendarNewItem(
            model: ScriptedNewItemScreenModel(state: NewItemState(phase: .saving, defaultDay: day.key))
        )
        desk.finish(form)
        let (editor, model) = editor(on: desk, board: board)
        await wait { model.observations > 0 }
        model.publish(details(isAsking: true, isSaving: true))
        await wait { editor.isWaitingForPerson }
        editor.beginInviting(ScriptedInviteePickerScreenModel(state: InviteePickerState(saving: true)))
        desk.retire(editor)
        XCTAssertTrue(editor.isBusy)
        XCTAssertTrue(form.isSaving)
        desk.sessionEnded()
        XCTAssertFalse(editor.isBusy)
        XCTAssertFalse(editor.isWaitingForPerson)
        XCTAssertFalse(form.isSaving)
        XCTAssertFalse(form.isTelling)
    }

    func testAnEditorAndAFormAreLetGoAfterTheSessionEnded() async {
        weak var leftEditor: CalendarEditor?
        weak var leftForm: CalendarNewItem?
        let desk = CalendarDesk()
        do {
            let editor = CalendarEditor(
                kind: .event, key: "k", model: ScriptedItemDetailsScreenModel(state: details(isSaving: true)),
                asker: asker
            )
            let form = CalendarNewItem(
                model: ScriptedNewItemScreenModel(state: NewItemState(phase: .saving, defaultDay: day.key))
            )
            desk.keep(editor)
            desk.retire(editor)
            desk.finish(form)
            (leftEditor, leftForm) = (editor, form)
        }
        desk.sessionEnded()
        await wait { leftEditor == nil && leftForm == nil }
    }

    func testTheDeskOfTheAppIsAskedBeforeItEnds() async {
        let (_, board) = page(desk: .shared)
        board.create(on: day, minutes: 600)
        board.newItem = CalendarNewItem(
            model: ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: day.key))
        )
        board.newItem?.title = "Trip"
        XCTAssertTrue(MacOpenWork.shared.hasWork)
        board.dropNewItem()
        // What the page sent before counts as on its way for a turn.
        await wait { !MacOpenWork.shared.hasWork }
    }
}

// MARK: - Helpers
private extension CalendarDeskTests {

    func page(patience: Duration = .seconds(20), desk: CalendarDesk? = nil) -> (CalendarDesk, CalendarBoard) {
        let desk = desk ?? CalendarDesk(patience: patience)
        let model = ScriptedCalendarScreenModel(
            state: CalendarState(phase: .content, selectedDay: day.key, today: day.key)
        )
        let board = CalendarBoard(place: MacCalendarPlace(mode: .week), model: model, defaults: defaults, desk: desk)
        return (desk, board)
    }

    func editor(on desk: CalendarDesk, board: CalendarBoard) -> (CalendarEditor, ScriptedItemDetailsScreenModel) {
        let model = ScriptedItemDetailsScreenModel(state: details())
        let editor = CalendarEditor(kind: .event, key: "k", model: model, board: board, asker: asker)
        desk.keep(editor)
        return (editor, model)
    }

    func details(title: String = "Lunch", isAsking: Bool = false, isSaving: Bool = false) -> ItemDetailsState {
        var state = ItemDetailsState(
            phase: .content, kind: .event, title: title, repeating: true, askingScope: isAsking
        )
        state.saving = isSaving
        return state
    }

    func wait(until condition: () -> Bool) async {
        for _ in 0..<500 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
