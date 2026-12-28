import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class CalendarEditorTests: XCTestCase {

    private let asker = ScriptedCalendarAsking()

    private func details(asking: Bool = false, notice: Failed? = nil, saving: Bool = false) -> ItemDetailsState {
        var state = ItemDetailsState(
            phase: .content, kind: .event, title: "Lunch", notice: notice, repeating: true, askingScope: asking
        )
        state.saving = saving
        return state
    }

    private func editor(asking: Bool = false) -> (CalendarEditor, ScriptedItemDetailsScreenModel) {
        let model = ScriptedItemDetailsScreenModel(state: details(asking: asking))
        return (CalendarEditor(kind: .event, key: "k", model: model, asker: asker), model)
    }

    private func publish(
        _ state: ItemDetailsState, by model: ScriptedItemDetailsScreenModel, to editor: CalendarEditor
    ) async {
        await wait { model.observations > 0 }
        model.publish(state)
        await wait { editor.store.state == state }
    }

    private func wait(until condition: () -> Bool) async {
        for _ in 0..<500 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }

    func testTheEditorOfAnItemOfATenantAsksItsModelsAndNeverThePersonalOnes() {
        for spaceId in [nil, "s"] {
            let models = ScriptedScreenModelFactory()
            var asked: [String?] = []
            models.itemDetails = { _, _ in
                asked.append(nil)
                return ScriptedItemDetailsScreenModel(state: self.details())
            }
            models.space = { id in
                let space = ScriptedSpaceScreenModelFactory(id)
                space.itemDetails = { _, _ in
                    asked.append(id)
                    return ScriptedItemDetailsScreenModel(state: self.details())
                }
                return space
            }
            let board = CalendarBoard(
                place: MacCalendarPlace(mode: .week),
                model: ScriptedCalendarScreenModel(
                    state: CalendarState(phase: .content, selectedDay: "2026-12-22", today: "2026-12-22")
                ),
                desk: CalendarDesk()
            )
            let item = CalendarItem(
                id: "e", kind: .event, title: "Lunch", color: "", date: "2026-12-22", allDay: false,
                startMinutes: 600, endMinutes: 660, hasEnd: true, spaceId: spaceId
            )
            XCTAssertEqual(board.editor(for: item, models: models).spaceId, spaceId)
            XCTAssertEqual(asked, [spaceId])
        }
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
        await wait { model.observations > 0 }
        for title in ["Dinner", "Renamed elsewhere"] {
            model.publish(ItemDetailsState(phase: .content, kind: .event, title: title))
            await wait { editor.store.state.title == title }
        }
        XCTAssertEqual(editor.text(.title), "Renamed elsewhere")
        XCTAssertEqual(model.actions.count, 2)
    }

    func testATextTypedWhileTheItemWasChangedElsewhereSaysWhatItsFieldShowed() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Din"
        editor.binding(.place).wrappedValue = "Prague"
        await publish(ItemDetailsState(phase: .content, kind: .event, title: "Brunch"), by: model, to: editor)
        editor.binding(.title).wrappedValue = "Dinner"
        editor.close()
        XCTAssertEqual(model.actions, [.setTitle("Dinner", shown: "Lunch"), .setPlace("Prague")])
    }

    func testATextTypedOnAfterItsWriteSaysThatWrite() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        editor.binding(.title).wrappedValue = "Dinner at eight"
        for title in ["Dinner", "Brunch"] {
            await publish(ItemDetailsState(phase: .content, kind: .event, title: title), by: model, to: editor)
        }
        editor.commit(.title)
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .setTitle("Dinner at eight", shown: "Dinner")])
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

    func testATitleEmptiedWhileItsLastTextIsWrittenShowsTheStoredOne() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        editor.binding(.title).wrappedValue = ""
        editor.commit(.title)
        await wait { model.observations > 0 }
        model.publish(ItemDetailsState(phase: .content, kind: .event, title: "Dinner"))
        await wait { editor.store.state.title == "Dinner" }
        XCTAssertEqual(editor.text(.title), "Dinner")
        XCTAssertEqual(model.actions, [.setTitle("Dinner")])
    }

    func testARefusalIsToldOnceAndDismissed() async {
        let (editor, model) = editor()
        await publish(details(notice: Failed(kind: .rejected)), by: model, to: editor)
        XCTAssertEqual(asker.told, [.rejected])
        asker.done[0]()
        XCTAssertEqual(model.actions, [.dismissNotice])
    }

    func testARefusalThatComesWhileAnotherIsToldIsToldAfterIt() async {
        let (editor, model) = editor()
        await publish(details(notice: Failed(kind: .rejected)), by: model, to: editor)
        await publish(details(notice: Failed(kind: .unavailable)), by: model, to: editor)
        XCTAssertEqual(asker.told, [.rejected])
        asker.done[0]()
        XCTAssertEqual(asker.told, [.rejected, .unavailable])
        XCTAssertEqual(model.actions, [])
        XCTAssertTrue(editor.isWaitingForPerson)
        asker.done[1]()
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
        asker.done[0]()
        for _ in 0..<300 where !desk.editors.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(desk.editors.count, 0)
    }

    func testTheEditorStaysOpenUntilTheLastPlaceThatShowsItIsGone() {
        let desk = CalendarDesk()
        let (editor, model) = editor()
        desk.keep(editor)
        editor.holders = 2
        editor.binding(.title).wrappedValue = "Dinner"
        desk.release(editor)
        XCTAssertFalse(editor.isClosed)
        XCTAssertEqual(model.actions, [])
        desk.release(editor)
        XCTAssertTrue(editor.isClosed)
        XCTAssertEqual(model.actions, [.setTitle("Dinner")])
    }

    func testLeavingThePageWritesWhatIsTypedInTheDetailsAndInTheFormOfANewItem() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "CalendarEditorTests"))
        defaults.removePersistentDomain(forName: "CalendarEditorTests")
        let desk = CalendarDesk()
        let calendar = ScriptedCalendarScreenModel(
            state: CalendarState(phase: .content, selectedDay: "2026-12-21", today: "2026-12-21")
        )
        let board = CalendarBoard(place: MacCalendarPlace(), model: calendar, defaults: defaults, desk: desk)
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

    // MARK: - Refusals and moves
    func testARefusalOfTheBindingIsToldOnceAndTheTypedTextGivesWay() async {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        var refused = details()
        refused.bindingRefused = true
        await publish(refused, by: model, to: editor)
        XCTAssertEqual(editor.text(.title), "Lunch")
        XCTAssertEqual(asker.toldBinding, 1)
        XCTAssertEqual(asker.told, [])
        XCTAssertTrue(editor.isWaitingForPerson)
        asker.done.first?()
        XCTAssertEqual(model.actions.last, .dismissNotice)
    }

    func testATaskWithANewIdClosesTheEditorAndAnEventOrTheSameIdStays() async {
        let cases: [(kind: ItemKind, id: String, stays: Bool)] = [
            (.task, "new", false), (.task, "k", true), (.event, "new", true),
        ]
        for entry in cases {
            let board = CalendarBoard(
                place: MacCalendarPlace(mode: .week), model: ScriptedCalendarScreenModel(
                    state: CalendarState(phase: .content, selectedDay: "2026-12-22", today: "2026-12-22")
                ),
                desk: CalendarDesk()
            )
            board.isOpen = true
            let model = ScriptedItemDetailsScreenModel(state: details())
            let editor = CalendarEditor(kind: entry.kind, key: "k", model: model, board: board, asker: asker)
            await wait { model.observations > 0 }
            model.emit(.moved(itemId: entry.id, spaceId: "s"))
            for _ in 0..<20 { await Task.yield() }
            XCTAssertEqual(board.isOpen, entry.stays, "\(entry)")
            withExtendedLifetime(editor) {}
        }
    }

    func testTheEditorChangesOnlyWhatTheCalendarTheRoleAndTheBindingAllow() {
        let cases: [(editable: Bool, readOnly: Bool, bound: Bool, expected: Bool)] = [
            (true, false, false, true), (false, false, false, false), (true, true, false, false),
            (true, false, true, false),
        ]
        for entry in cases {
            var state = details()
            state.readOnly = entry.readOnly
            state.bindingReadOnly = entry.bound
            let item = CalendarItem(
                id: "e", kind: .event, title: "Lunch", color: "", date: "2026-12-22", allDay: false,
                editable: entry.editable, spaceId: "s"
            )
            XCTAssertEqual(item.isEditable(in: state), entry.expected, "\(entry)")
        }
    }

    func testATextTypedBeforeThePersonLostTheRightIsToldAndNotSent() async {
        let cases: [(readOnly: Bool, bound: Bool)] = [(true, false), (false, true)]
        for entry in cases {
            let asker = ScriptedCalendarAsking()
            let model = ScriptedItemDetailsScreenModel(state: details())
            let editor = CalendarEditor(kind: .event, key: "k", model: model, asker: asker)
            editor.binding(.title).wrappedValue = "Dinner"
            var locked = details()
            locked.readOnly = entry.readOnly
            locked.bindingReadOnly = entry.bound
            await publish(locked, by: model, to: editor)
            editor.close()
            XCTAssertEqual(model.actions, [], "\(entry)")
            XCTAssertEqual(asker.toldBinding, entry.bound ? 1 : 0, "\(entry)")
            XCTAssertEqual(asker.told, entry.bound ? [] : [.rejected], "\(entry)")
            XCTAssertTrue(editor.isWaitingForPerson, "\(entry)")
        }
    }

    func testAFailureThatComesWhileTheBindingIsToldIsToldToo() async {
        let (editor, model) = editor()
        var refused = details()
        refused.bindingRefused = true
        await publish(refused, by: model, to: editor)
        refused.notice = Failed(kind: .unavailable)
        await publish(refused, by: model, to: editor)
        asker.done.first?()
        XCTAssertEqual(asker.told, [.unavailable])
        XCTAssertEqual(model.actions, [])
        asker.done.last?()
        XCTAssertEqual(model.actions, [.dismissNotice])
        XCTAssertEqual(asker.toldBinding, 1)
    }
}
