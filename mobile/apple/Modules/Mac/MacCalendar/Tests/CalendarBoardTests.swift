import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class CalendarBoardTests: XCTestCase {

    private let today = CalDay(year: 2026, month: 12, day: 22)
    private var defaults = UserDefaults()
    private let desk = CalendarDesk()

    override func setUp() async throws {
        let name = "CalendarBoardTests"
        defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
    }

    private func state(
        items: [CalendarItem] = [], drag: CalendarDrag? = nil, clipboard: CalendarClipboard? = nil
    ) -> CalendarState {
        let window = today.loadedWindow
        let days = (window.lowerBound.number...window.upperBound.number).map { number in
            let key = CalDay(number).key
            return CalendarDayState(date: key, items: items.filter { $0.date == key })
        }
        return CalendarState(
            phase: .content, selectedDay: today.key, today: today.key, nowMinutes: 600, timezone: "Europe/Prague",
            days: days, drag: drag, clipboard: clipboard
        )
    }

    private func item(
        _ id: String, key: String? = nil, title: String? = nil, day: CalDay? = nil, endDate: String? = nil,
        repeating: Bool = false
    ) -> CalendarItem {
        CalendarItem(
            id: id, key: key, kind: .event, title: title ?? id, color: "", date: (day ?? today).key, endDate: endDate,
            allDay: false, startMinutes: 600, endMinutes: 660, hasEnd: true, timeFrom: 600, timeTo: 660,
            repeating: repeating
        )
    }

    private func board(_ state: CalendarState) -> (CalendarBoard, ScriptedCalendarScreenModel) {
        let model = ScriptedCalendarScreenModel(state: state)
        let board = CalendarBoard(place: MacCalendarPlace(mode: .week), model: model, defaults: defaults, desk: desk)
        return (board, model)
    }

    func testAnItemOfASharedProjectIsGivenToSempAndOpenedInItsTenant() {
        let shared = CalendarItem(
            id: "e", kind: .event, title: "Lunch", color: "", date: today.key, allDay: false, startMinutes: 600,
            endMinutes: 660, hasEnd: true, spaceId: "s"
        )
        XCTAssertEqual(shared.sempTarget?.spaceId, "s")
        XCTAssertNil(item("own").sempTarget?.spaceId)
        let (board, _) = board(state())
        var opened: [MacDestination] = []
        board.open = { destination, _ in opened.append(destination) }
        // Not in the grid, as on a hidden calendar: a search result opens its details.
        board.show(CalendarWanted(kind: .task, id: "t", day: today, spaceId: "s"))
        XCTAssertEqual(opened, [.item(kind: .task, id: "t", spaceId: "s")])
    }

    func testTheViewIsRememberedAndTellsTheSharedCalendarTheDay() {
        let (board, model) = board(state())
        board.show(.month)
        XCTAssertEqual(model.actions, [.navigation(.show(zoom: .month, day: today.key))])
        let another = CalendarBoard(place: MacCalendarPlace(), model: model, defaults: defaults, desk: desk)
        XCTAssertEqual(another.mode, .month)
    }

    func testAChangeGoesOnWhenThePageClosesBeforeItIsWritten() async throws {
        var busy = state()
        busy.busy = true
        let model = ScriptedCalendarScreenModel(state: busy)
        var board: CalendarBoard? = CalendarBoard(
            place: MacCalendarPlace(mode: .week), model: model, defaults: defaults, desk: desk
        )
        weak var kept = board?.store
        board?.send(.edit(.delete(itemId: "a")))
        board = nil
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertNotNil(kept)
        model.publish(state())
        for _ in 0..<300 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(kept)
    }

    func testAnEventJustMadeIsSelectedBeforeItsDayHoldsIt() {
        let (board, _) = board(state())
        let form = CalendarNewItem(
            model: ScriptedNewItemScreenModel(state: NewItemState(phase: .editing, defaultDay: today.key))
        )
        form.title = "Lunch"
        board.create(on: today, minutes: 600)
        board.newItem = form
        board.submitNewItem()
        board.created("made", by: form)
        board.take(state(items: [item("other")]))
        XCTAssertEqual(board.selection?.id, "made")
        board.take(state(items: [item("made", title: "Lunch"), item("other", title: "Lunch")]))
        XCTAssertEqual(board.selectedItem?.id, "made")
        board.take(state(items: [item("other", title: "Lunch"), item("server", title: "Lunch")]))
        XCTAssertEqual(board.selectedItem?.id, "server", "The id of the device gave way to the one of the server")
        board.take(state(items: [item("other", title: "Lunch")]))
        XCTAssertNil(board.selection)
    }

    func testTheDayViewLetsGoOfAnItemOfAnotherDayAndKeepsOneThatGoesOn() {
        let trip = item("trip", day: today, endDate: (today + 1).key)
        let next = item("trip", day: today + 1, endDate: (today + 1).key)
        let (board, _) = board(state(items: [trip, next, item("lunch", day: today + 1)]))
        board.show(.day, day: today)
        board.select(trip, on: today, opens: true)
        board.move(to: today + 1)
        XCTAssertEqual(board.selection?.day, today + 1)
        XCTAssertTrue(board.isOpen)
        board.select(item("lunch", day: today + 1), on: today + 1, opens: true)
        board.reveal(today + 3)
        XCTAssertNil(board.selection)
        XCTAssertFalse(board.isOpen)
    }

    func testTheSelectedEventStaysSelectedWhenAWriteMovesItAndGivesItAnotherId() {
        let (board, _) = board(state(items: [item("s@1", key: "k")]))
        board.select(item("s@1", key: "k"), on: today, opens: true)
        board.take(state(items: [item("stored", key: "k", day: today + 2)]))
        XCTAssertEqual(board.selectedItem?.id, "stored")
        XCTAssertEqual(board.selection?.day, today + 2)
        XCTAssertTrue(board.isOpen)
        board.take(state())
        XCTAssertNil(board.selection)
        XCTAssertFalse(board.isOpen)
    }

    func testTheDaysAreNotTurnedInTheSharedCalendarWhileAnItemIsDragged() {
        let (board, model) = board(state(items: [item("a")]))
        let drag = CalendarDrag(
            itemId: "a", date: today.key, allDay: false, startMinutes: 600, endMinutes: 660, intoEventId: nil,
            committing: false
        )
        board.take(state(items: [item("a")], drag: drag))
        board.arrived(at: today.monday + 7)
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(board.day, today + 7)
        board.take(state(items: [item("a")]))
        XCTAssertEqual(model.actions, [.navigation(.show(zoom: .day, day: (today + 7).key))])
    }

    func testADragThatIsGivenUpReadsTheDaysAgainBecauseChangesMeanwhileWereNotHeardOf() {
        let (board, model) = board(state(items: [item("a")]))
        board.endDrag(commit: true)
        board.take(state(items: [item("a")]))
        XCTAssertEqual(model.actions, [.gesture(.endDrag(commit: true))])
        board.endDrag(commit: false)
        board.take(state(items: [item("a")]))
        XCTAssertEqual(model.actions.suffix(2), [.gesture(.endDrag(commit: false)), .navigation(.refresh)])
    }

    func testARepeatingEventAsksBeforeItIsDeletedAndAnyOtherDoesNot() {
        let (board, model) = board(state())
        board.delete(item("once"))
        XCTAssertEqual(model.actions, [.edit(.delete(itemId: "once"))])
        board.delete(item("weekly", repeating: true))
        XCTAssertEqual(board.deleting?.id, "weekly")
        XCTAssertEqual(model.actions.count, 1)
        board.answerDelete(following: true)
        XCTAssertEqual(model.actions.last, .edit(.deleteFollowing(itemId: "weekly")))
        XCTAssertNil(board.deleting)
    }

    func testAQuickSecondClickOnACheckMarkSkipsTheTask() {
        let (board, model) = board(state())
        board.toggle(taskId: "t", inEventId: nil)
        board.toggle(taskId: "t", inEventId: nil)
        XCTAssertEqual(model.actions, [
            .gesture(.toggleDone(itemId: "t", inEventId: nil)), .gesture(.skipTask(itemId: "t", inEventId: nil))
        ])
    }

    func testAPasteGoesToTheClickedDayAndLeavesTheTimeToTheItem() {
        let (board, model) = board(state(clipboard: CalendarClipboard(mode: .copied, title: "a")))
        board.copy(item("a"), cutting: false)
        board.select(nil, on: today + 1, opens: false)
        board.paste()
        XCTAssertEqual(
            model.actions.last, .edit(.pasteAt(day: (today + 1).key, rawStart: nil))
        )
    }

    func testKeysChangeTheViewAndThoseWithAModifierAreLeftToTheMenus() {
        let (board, _) = board(state())
        XCTAssertTrue(board.handle(MacKeyPress(.character("m"))))
        XCTAssertEqual(board.mode, .month)
        XCTAssertFalse(board.handle(MacKeyPress(.character("d"), isCommand: true)))
        XCTAssertEqual(board.mode, .month)
        XCTAssertFalse(board.handle(MacKeyPress(.escape)))
    }

    func testAnItemOnAHiddenCalendarOpensBesideTheCalendar() {
        let (board, _) = board(state(items: [item("series@\(today.key)")]))
        var opened: [MacDestination] = []
        board.open = { destination, _ in opened.append(destination) }
        board.show(CalendarWanted(kind: .event, id: "series", day: today))
        XCTAssertEqual(board.selectedItem?.id, "series@\(today.key)")
        XCTAssertEqual(opened, [])
        board.show(CalendarWanted(kind: .task, id: "hidden", day: today))
        XCTAssertEqual(opened, [.item(kind: .task, id: "hidden")])
    }

    func testAPageOpenedForAnItemSelectsItOnceItsDayIsRead() {
        let model = ScriptedCalendarScreenModel(
            state: CalendarState(phase: .loading, selectedDay: today.key, today: today.key)
        )
        let place = MacCalendarPlace(day: today.key, mode: .day, selectedItemId: "a")
        let board = CalendarBoard(place: place, model: model, defaults: defaults, desk: desk)
        var opened: [MacDestination] = []
        board.open = { destination, _ in opened.append(destination) }
        XCTAssertNil(board.selection)
        board.take(state(items: [item("a"), item("b")]))
        XCTAssertEqual(board.selectedItem?.id, "a")
        XCTAssertTrue(board.isOpen)
        board.select(item("b"), on: today, opens: false)
        board.take(state(items: [item("a", title: "Renamed"), item("b")]))
        XCTAssertEqual(board.selectedItem?.id, "b", "The place is followed once")
        XCTAssertEqual(opened, [])
    }

    func testAnItemOfAPlaceThatIsOnAHiddenCalendarIsNotTakenForAnEvent() {
        let place = MacCalendarPlace(day: today.key, mode: .day, selectedItemId: "hidden")
        let model = ScriptedCalendarScreenModel(
            state: CalendarState(phase: .loading, selectedDay: today.key, today: today.key)
        )
        let board = CalendarBoard(place: place, model: model, defaults: defaults, desk: desk)
        var opened: [MacDestination] = []
        board.open = { destination, _ in opened.append(destination) }
        board.take(state(items: [item("a")]))
        XCTAssertNil(board.selection)
        XCTAssertEqual(opened, [])
    }

    func testTabGoesThroughADayInTheOrderOfTheSharedCalendar() {
        let (board, _) = board(state(items: [item("z"), item("a"), item("m")]))
        board.show(.day, day: today)
        let order = (0..<3).map { _ -> String? in
            XCTAssertTrue(board.handle(MacKeyPress(.tab)))
            return board.selectedItem?.id
        }
        XCTAssertEqual(order, ["z", "a", "m"])
    }

    func testTheNightOfADayIsTheOneThatBeginsOnItElseTheOneThatEnds() {
        let sleep = { (night: CalDay) in
            CalendarSleep(
                night: night.key, bedMinutes: 1350, wakeMinutes: 420, alarm: false, changed: false, prepMinutes: nil,
                fromMinutes: 0, toMinutes: 420
            )
        }
        var state = state()
        let index = state.days.firstIndex { $0.date == today.key } ?? 0
        state.days[index] = CalendarDayState(date: today.key, items: [], sleepMorning: sleep(today + -1))
        let (board, _) = board(state)
        XCTAssertEqual(board.night, (today + -1).key)
        state.days[index] = CalendarDayState(
            date: today.key, items: [], sleepEvening: sleep(today), sleepMorning: sleep(today + -1)
        )
        board.take(state)
        XCTAssertEqual(board.night, today.key)
        board.show(.month)
        XCTAssertNil(board.night)
    }
}
