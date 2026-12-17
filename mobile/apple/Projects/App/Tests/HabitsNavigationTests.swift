import CoreKit
import NavigatorUI
import OverviewFeature
import XCTest

@testable import Alldots

/// The routes of the habits: the Overview row pushes the screen onto its own stack, and the task of a habit opens as a
/// sheet over the stack of the tab that showed the habits.
final class HabitsNavigationTests: XCTestCase {

    @MainActor
    func testTheHabitsRowOfTheOverviewPushesTheHabitsOntoTheOverviewStack() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppOverviewRouter(context: context).show(.habits)
        XCTAssertEqual(overview.pushed, [.habits(tab: .overview)])
    }

    @MainActor
    func testTheHabitsScreenIsNotASheetAndThePresentationOfOtherDestinationsIsKept() {
        XCTAssertFalse(AppDestination.habits(tab: .overview).presentsAsSheet)
        XCTAssertEqual(AppDestination.habits(tab: .overview), .habits(tab: .overview))
        XCTAssertNotEqual(AppDestination.habits(tab: .overview), .habits(tab: .calendar))
    }
}

// MARK: - Spies
@MainActor
private final class StackSpy: StackNavigating {

    // MARK: - Properties
    private(set) var pushed: [AppDestination] = []

    var top: AppDestination? { pushed.last }

    // MARK: - Protocol conformance
    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {}

    func dismissPresented() {}
}
