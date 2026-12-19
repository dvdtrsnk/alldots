import CoreKit
import XCTest

@testable import CalendarFeature

final class CalendarAgendaViewModelTests: XCTestCase {

    private let event = CalendarAgendaEntry(id: "e1", kind: .event, title: "Meeting", timeFrom: "14:00")
    private let task = CalendarAgendaEntry(id: "t1", kind: .task, title: "Invoice", allDay: true)
    private let spaceEvent = CalendarAgendaEntry(
        id: "e1", kind: .event, title: "Family dinner", timeFrom: "18:00", spaceId: "s1", key: "s1:e1"
    )

    private var content: CalendarAgendaState {
        CalendarAgendaState(
            phase: .content,
            days: [
                CalendarAgendaDay(day: "2026-11-16", entries: [event]),
                CalendarAgendaDay(day: "2026-11-17", entries: [task])
            ],
            hasMore: true
        )
    }

    @MainActor
    func testEveryIntentIsForwardedToTheModel() {
        let model = ScriptedCalendarAgendaScreenModel(state: content)
        let viewModel = CalendarAgendaViewModel(model: model, router: AgendaRouterSpy())
        viewModel.retry()
        viewModel.loadMore()
        viewModel.search("Invoice")
        viewModel.open(task)
        XCTAssertEqual(model.actions, [.retry, .loadMore, .search("Invoice"), .open(key: "t1")])
    }

    @MainActor
    func testOpeningAnEntryOfASpaceSendsItsKeyAndShowsItsDetailsInThatSpace() async throws {
        var state = content
        state.days = [CalendarAgendaDay(day: "2026-11-18", entries: [event, spaceEvent])]
        let model = ScriptedCalendarAgendaScreenModel(state: state)
        let router = AgendaRouterSpy()
        let viewModel = CalendarAgendaViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.open(spaceEvent)
        model.emit(.openDetails(kind: .event, id: "e1", spaceId: "s1"))
        for _ in 0..<200 where router.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.actions, [.open(key: "s1:e1")])
        XCTAssertEqual(router.calls, ["details e1 event 2026-11-18 space s1"])
    }

    @MainActor
    func testOpeningAnEntryShowsItsDetailsOnItsDay() async throws {
        let model = ScriptedCalendarAgendaScreenModel(state: content)
        let router = AgendaRouterSpy()
        let viewModel = CalendarAgendaViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.openDetails(kind: .event, id: "e1"))
        model.emit(.openDetails(kind: .task, id: "t1"))
        for _ in 0..<200 where router.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(router.calls, ["details e1 event 2026-11-16", "details t1 task 2026-11-17"])
    }

    @MainActor
    func testOpeningASearchMatchShowsItsDetailsOnItsDay() async throws {
        let past = CalendarAgendaEntry(id: "p1", kind: .event, title: "Earlier", allDay: true)
        var state = content
        state.searchPhase = .results
        state.matches = [CalendarAgendaDay(day: "2026-10-01", entries: [past])]
        let model = ScriptedCalendarAgendaScreenModel(state: state)
        let router = AgendaRouterSpy()
        let viewModel = CalendarAgendaViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.openDetails(kind: .event, id: "p1"))
        for _ in 0..<200 where router.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(router.calls, ["details p1 event 2026-10-01"])
    }
}

// MARK: - Spies
@MainActor
private final class AgendaRouterSpy: CalendarRouting {

    var calls: [String] = []

    func showDetails(itemId: String, kind: CalendarItemKind, day: String, space: String?) {
        let inSpace = space.map { " space \($0)" } ?? ""
        calls.append("details \(itemId) \(kind == .event ? "event" : "task") \(day)" + inSpace)
    }

    func showCalendars() {}

    func showInvitations() {}

    func showNewItem(day: String, startMinutes: Int?, onClose: @escaping @MainActor () -> Void) {}

    func showSleepNight(night: String) {}

    func showSleepPlan() {}

    func showAgenda(from day: String, searching: Bool) {}
}
