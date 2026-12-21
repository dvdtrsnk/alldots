import XCTest

@testable import Alldots

final class ItemDetailsNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testAnAttendeesPersonClosesTheSheetAndOpensOnTheStackOfItsTab() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let overview = StackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        AppItemDetailsRouter(context: context, tab: .calendar).showPerson(personId: "p-eva")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(calendar.pushed, [.collectionItem(itemId: "p-eva", databaseKey: "people", tab: .calendar)])
        XCTAssertTrue(calendar.sheets.isEmpty)
        XCTAssertEqual(overview.dismissals, 0)
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testAnEventSharedToASpaceClosesTheSheetAndOpensTheSpaceEventSheetOnItsTab() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let overview = StackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        AppItemDetailsRouter(context: context, tab: .calendar).showSharedEvent(spaceId: "s1", eventId: "space-e1")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(
            calendar.sheets,
            [.details(ItemDetailsTarget(kind: .event, id: "space-e1", tab: .calendar, space: "s1"))]
        )
        XCTAssertTrue(calendar.pushed.isEmpty)
        XCTAssertEqual(overview.dismissals, 0)
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    @MainActor
    func testAnAttendeesPersonOpensOnTheTabUnderAnEventSheetWhosePageCoversIt() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let page = StackSpy()
        context.register(calendar, for: .calendar)
        context.cover(.calendar, with: page)
        AppItemDetailsRouter(context: context, tab: .calendar).showPerson(personId: "p-eva")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(calendar.pushed, [.collectionItem(itemId: "p-eva", databaseKey: "people", tab: .calendar)])
        XCTAssertTrue(page.pushed.isEmpty)
        XCTAssertTrue(context.stack(for: .calendar) === calendar)
        context.uncover(.calendar, from: page)
        XCTAssertTrue(context.stack(for: .calendar) === calendar, "The closing sheet must not take the tab again")
    }
}

// MARK: - Spies
@MainActor
private final class StackSpy {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
    private(set) var dismissals = 0
}

// MARK: - Protocol conformance
extension StackSpy: StackNavigating {

    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {
        dismissals += 1
    }
}
