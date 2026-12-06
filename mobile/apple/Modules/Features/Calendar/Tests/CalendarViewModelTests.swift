import CoreKit
import XCTest

@testable import CalendarFeature

final class CalendarViewModelTests: XCTestCase {

    // MARK: - Properties
    private var loading: CalendarState {
        CalendarState(phase: .loading, selectedDay: "2026-10-16", today: "2026-10-16")
    }

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let viewModel = CalendarViewModel(model: model, router: CalendarRouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        model.publish(CalendarState(phase: .content, selectedDay: "2026-10-16", today: "2026-10-16"))
        try await eventually { viewModel.state.phase == .content }
        XCTAssertEqual(viewModel.state.phase, .content)
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testEveryIntentIsForwardedToTheModelInItsGroup() {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        viewModel.navigate(.goToday)
        viewModel.gesture(.tap(itemId: "e1"))
        viewModel.edit(.cut(itemId: "e1"))
        viewModel.open(.calendars)
        viewModel.send(.navigation(.retry))
        XCTAssertEqual(model.actions, [
            .navigation(.goToday),
            .gesture(.tap(itemId: "e1")),
            .edit(.cut(itemId: "e1")),
            .open(.calendars),
            .navigation(.retry)
        ])
        XCTAssertTrue(router.calls.isEmpty, "Only an effect of the shared ViewModel navigates")
    }

    @MainActor
    func testEffectsBecomeRouterCallsIncludingOnesRaisedBeforeObservation() async throws {
        let model = ScriptedCalendarScreenModel(
            state: loading,
            effects: [.openDetails(itemId: "e1", kind: .task, day: "2026-10-16")]
        )
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        model.emit(.openCalendars)
        model.emit(.openInvitations)
        model.emit(.openNewItem(day: "2026-10-17"))
        model.emit(.openSleep(night: "2026-10-16"))
        model.emit(.openAgenda(day: "2026-10-16"))
        try await eventually { router.calls.count == 6 }
        XCTAssertEqual(
            router.calls,
            [
                "details e1 task 2026-10-16", "calendars", "invitations", "newItem 2026-10-17",
                "sleepNight 2026-10-16", "agenda 2026-10-16"
            ]
        )
        observer.cancel()
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedCalendarScreenModel?
        var viewModel: CalendarViewModel?
        autoreleasepool {
            let model = ScriptedCalendarScreenModel(state: loading)
            weakModel = model
            viewModel = CalendarViewModel(model: model, router: CalendarRouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
    }

    @MainActor
    func testAHeldNewEventMovesWithinTheDayThenOpensItsSheetOnceAndStaysUntilTheSheetCloses() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        for (start, held) in [(600, 600), (-15, 0), (23 * 60, CalendarNewEvent.latestStart), (540, 540)] {
            viewModel.holdNewEvent(day: "2026-10-16", startMinutes: start)
            XCTAssertEqual(viewModel.newEvent, CalendarNewEvent(day: "2026-10-16", startMinutes: held, opened: false))
        }
        viewModel.openNewEvent()
        viewModel.openNewEvent()
        XCTAssertEqual(model.actions, [.open(.newItem(day: "2026-10-16", startMinutes: 540))])
        XCTAssertEqual(viewModel.newEvent?.opened, true)
        viewModel.dropNewEvent()
        XCTAssertNotNil(viewModel.newEvent, "An opened new event stays drawn under its sheet")
        model.emit(.openNewItem(day: "2026-10-16", startMinutes: 540))
        try await eventually { router.calls.count == 1 }
        XCTAssertEqual(router.calls, ["newItem 2026-10-16 540"])
        router.closeNewItem?()
        XCTAssertNil(viewModel.newEvent, "Nothing the sheet wrote is awaited, so the new event goes with it")
        XCTAssertEqual(model.actions.last, .open(.newItemClosed))
        observer.cancel()
    }

    @MainActor
    func testANewEventSavedInItsSheetStaysDrawnUntilTheDaysShownHoldIt() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 540)
        viewModel.openNewEvent()
        model.emit(.openNewItem(day: "2026-10-16", startMinutes: 540))
        try await eventually { router.closeNewItem != nil }
        var awaiting = CalendarState(phase: .content, selectedDay: "2026-10-16", today: "2026-10-16")
        awaiting.awaitsWrite = true
        model.publish(awaiting)
        try await eventually { viewModel.state.awaitsWrite }

        router.closeNewItem?()
        XCTAssertEqual(model.actions.last, .open(.newItemClosed))
        XCTAssertEqual(viewModel.newEvent?.startMinutes, 540, "Its place is not left empty while the write is read")

        awaiting.awaitsWrite = false
        model.publish(awaiting)
        try await eventually { viewModel.newEvent == nil }
        XCTAssertFalse(viewModel.state.awaitsWrite)
        observer.cancel()
    }

    @MainActor
    func testHoldingTheSamePlaceWhileTheSavedEventIsReadReplacesItWithAFreshHold() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 540)
        viewModel.openNewEvent()
        model.emit(.openNewItem(day: "2026-10-16", startMinutes: 540))
        try await eventually { router.closeNewItem != nil }
        var awaiting = CalendarState(phase: .content, selectedDay: "2026-10-16", today: "2026-10-16")
        awaiting.awaitsWrite = true
        model.publish(awaiting)
        try await eventually { viewModel.state.awaitsWrite }
        router.closeNewItem?()
        XCTAssertEqual(viewModel.newEvent?.opened, true)

        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 540)
        XCTAssertEqual(viewModel.newEvent?.opened, false, "The place is held again, not skipped as already held")

        awaiting.awaitsWrite = false
        model.publish(awaiting)
        try await eventually { !viewModel.state.awaitsWrite }
        XCTAssertEqual(viewModel.newEvent?.opened, false, "A later read does not drop the new hold")
        observer.cancel()
    }

    @MainActor
    func testANewEventLetGoOfWithoutItsSheetIsDropped() {
        let model = ScriptedCalendarScreenModel(state: loading)
        let viewModel = CalendarViewModel(model: model, router: CalendarRouterSpy())
        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 600)
        viewModel.dropNewEvent()
        XCTAssertNil(viewModel.newEvent)
        viewModel.openNewEvent()
        XCTAssertTrue(model.actions.isEmpty, "Nothing is held, so no sheet opens")
    }

    @MainActor
    func testSearchOpensTheListOfTheSelectedDaySearchingOnlyThatOnce() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        viewModel.search()
        XCTAssertEqual(model.actions, [.open(.agenda(day: "2026-10-16"))])
        model.emit(.openAgenda(day: "2026-10-16"))
        model.emit(.openAgenda(day: "2026-10-16"))
        try await eventually { router.calls.count == 2 }
        XCTAssertEqual(router.calls, ["agenda 2026-10-16 searching", "agenda 2026-10-16"])
        observer.cancel()
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
    }
}

// MARK: - Spies
@MainActor
final class CalendarRouterSpy {

    // MARK: - Properties
    /// What the router was asked, as `details <id> <kind> <day>`, `calendars`, `invitations`,
    /// `newItem <day> [<startMinutes>]`, `sleepNight <night>`, `sleepPlan` or `agenda <day> [searching]`.
    var calls: [String] = []
    /// What the last new item sheet runs when it closes.
    var closeNewItem: (@MainActor () -> Void)?
}

// MARK: - Protocol conformance
extension CalendarRouterSpy: CalendarRouting {

    func showDetails(itemId: String, kind: CalendarItemKind, day: String) {
        calls.append("details \(itemId) \(kind) \(day)")
    }

    func showCalendars() {
        calls.append("calendars")
    }

    func showInvitations() {
        calls.append("invitations")
    }

    func showNewItem(day: String, startMinutes: Int?, onClose: @escaping @MainActor () -> Void) {
        calls.append("newItem \(day)" + (startMinutes.map { " \($0)" } ?? ""))
        closeNewItem = onClose
    }

    func showSleepNight(night: String) {
        calls.append("sleepNight \(night)")
    }

    func showSleepPlan() {
        calls.append("sleepPlan")
    }

    func showAgenda(from day: String, searching: Bool) {
        calls.append("agenda \(day)" + (searching ? " searching" : ""))
    }
}
