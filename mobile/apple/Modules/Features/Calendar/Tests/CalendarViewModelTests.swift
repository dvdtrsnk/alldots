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
            effects: [.openDetails(itemId: "e1", kind: .task, day: "2026-10-16", spaceId: "s1")]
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
                "details e1 task 2026-10-16 space s1", "calendars", "invitations", "newItem 2026-10-17",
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
        XCTAssertNil(viewModel.newEvent, "The new event goes with its sheet")
        XCTAssertEqual(model.actions, [.open(.newItem(day: "2026-10-16", startMinutes: 540))])
        observer.cancel()
    }

    @MainActor
    func testANewEventSavedInItsSheetIsNotDrawnAsANewEventOnceTheSheetCloses() async throws {
        let model = ScriptedCalendarScreenModel(state: loading)
        let router = CalendarRouterSpy()
        let viewModel = CalendarViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 540)
        viewModel.openNewEvent()
        model.emit(.openNewItem(day: "2026-10-16", startMinutes: 540))
        try await eventually { router.closeNewItem != nil }
        let saved = CalendarItem(
            id: "new1", kind: .event, title: "Lunch", color: "#007AFF", date: "2026-10-16", allDay: false,
            startMinutes: 540, endMinutes: 600
        )
        model.publish(CalendarState(
            phase: .content, selectedDay: "2026-10-16", today: "2026-10-16",
            days: [CalendarDayState(date: "2026-10-16", items: [saved])]
        ))
        try await eventually { !viewModel.state.days.isEmpty }

        router.closeNewItem?()

        XCTAssertNil(viewModel.newEvent, "Only the saved event is drawn at its place, never the new event over it")
        viewModel.holdNewEvent(day: "2026-10-16", startMinutes: 540)
        XCTAssertEqual(viewModel.newEvent?.opened, false, "The place can be held again at once")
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

    func showDetails(itemId: String, kind: CalendarItemKind, day: String, space: String?) {
        calls.append("details \(itemId) \(kind) \(day)" + (space.map { " space \($0)" } ?? ""))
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
