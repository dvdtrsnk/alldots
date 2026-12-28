import XCTest

@testable import Alldots

/// The Calendar router presents its sheets, and the sleep sheets, over the Calendar tab's stack.
final class CalendarNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheRouterPresentsEverySheetOverTheCalendarStack() {
        let context = NavigationContext()
        let calendar = CalendarStackSpy()
        let overview = CalendarStackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        let router = AppCalendarRouter(context: context)
        router.showCalendars()
        router.showInvitations()
        router.showNewItem(day: "2026-10-17", startMinutes: 540) {}
        router.showSleepNight(night: "2026-10-16")
        router.showSleepPlan()
        XCTAssertEqual(
            calendar.sheets,
            [.calendars, .invitations, .newItem(
                day: "2026-10-17",
                startMinutes: 540
            ), .sleepNight(night: "2026-10-16"), .sleepPlan(night: nil)]
        )
        XCTAssertTrue(calendar.pushed.isEmpty)
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    @MainActor
    func testTheNewItemSheetTellsItsCallerOnceThatItClosed() {
        let context = NavigationContext()
        context.register(CalendarStackSpy(), for: .calendar)
        let router = AppCalendarRouter(context: context)
        var closed: [String] = []
        router.showNewItem(day: "2026-10-17", startMinutes: 540) { closed.append("first") }
        router.showNewItem(day: "2026-10-18", startMinutes: nil) { closed.append("second") }
        XCTAssertEqual(closed, ["first"], "A newer sheet closes the caller of the one it replaces")
        router.newItemSheetClosed()
        router.newItemSheetClosed()
        XCTAssertEqual(closed, ["first", "second"])
    }

    @MainActor
    func testASheetRequestedBeforeTheStackIsRegisteredIsDropped() {
        let context = NavigationContext()
        let router = AppCalendarRouter(context: context)
        router.showCalendars()
        let calendar = CalendarStackSpy()
        context.register(calendar, for: .calendar)
        XCTAssertTrue(calendar.sheets.isEmpty)
    }

    @MainActor
    func testOpeningAnEventOrATaskPresentsPodrobnostiOverTheCalendarStack() {
        let context = NavigationContext()
        let calendar = CalendarStackSpy()
        context.register(calendar, for: .calendar)
        let router = AppCalendarRouter(context: context)
        router.showDetails(itemId: "e1", kind: .event, day: "2026-10-16", space: nil)
        router.showDetails(itemId: "t1", kind: .task, day: "2026-10-16", space: nil)
        XCTAssertEqual(
            calendar.sheets,
            [.details(ItemDetailsTarget(kind: .event, id: "e1")), .details(ItemDetailsTarget(kind: .task, id: "t1"))]
        )
        guard case .details(let event) = calendar.sheets.first else { return XCTFail("No sheet") }
        XCTAssertEqual(event.opening, .details, "The Calendar opens an event on its Podrobnosti")
        XCTAssertTrue(calendar.pushed.isEmpty)
    }

    @MainActor
    func testOpeningAnItemOfASpacePresentsItsPodrobnostiInThatSpace() {
        let context = NavigationContext()
        let calendar = CalendarStackSpy()
        context.register(calendar, for: .calendar)
        let router = AppCalendarRouter(context: context)
        router.showDetails(itemId: "e1", kind: .event, day: "2026-10-16", space: "s1")
        router.showDetails(itemId: "t1", kind: .task, day: "2026-10-16", space: "s1")
        XCTAssertEqual(
            calendar.sheets,
            [
                .details(ItemDetailsTarget(kind: .event, id: "e1", space: "s1")),
                .details(ItemDetailsTarget(kind: .task, id: "t1", space: "s1"))
            ]
        )
        guard case .details(let event) = calendar.sheets.first else { return XCTFail("No sheet") }
        XCTAssertEqual(event.space, "s1", "The target carries the space; == alone would not tell the spaces apart")
        XCTAssertNotEqual(
            ItemDetailsTarget(kind: .event, id: "e1", space: "s1"), ItemDetailsTarget(kind: .event, id: "e1")
        )
    }

    @MainActor
    func testKindsWithoutADetailsSheetOpenNothing() {
        let context = NavigationContext()
        let calendar = CalendarStackSpy()
        context.register(calendar, for: .calendar)
        let router = AppCalendarRouter(context: context)
        router.showDetails(itemId: "b1", kind: .birthday, day: "2026-10-16", space: nil)
        router.showDetails(itemId: "h1", kind: .holiday, day: "2026-10-16", space: nil)
        router.showDetails(itemId: "s1", kind: .sleep, day: "2026-10-16", space: nil)
        XCTAssertTrue(calendar.pushed.isEmpty)
        XCTAssertTrue(calendar.sheets.isEmpty)
    }
}

// MARK: - Spies
@MainActor
private final class CalendarStackSpy {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
}

// MARK: - Protocol conformance
extension CalendarStackSpy: StackNavigating {

    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
