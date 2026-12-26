import NavigatorUI
import SwiftUI
import XCTest

@testable import Alldots

// MARK: - The context alone
extension LostSpaceNavigationTests {

    @MainActor
    func testTheNoticeNamesTheFirstProjectLostWhileItIsShown() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])

        context.closeSpace("s1", name: "Cottage")
        context.closeSpace("s2", name: "Garden")

        XCTAssertTrue(context.lostSpace.isShown)
        XCTAssertEqual(context.lostSpace.projectName, "Cottage")
        XCTAssertEqual(LostSpaceNotice(presentation: context.lostSpace).sentence, Text("project.lost \("Cottage")"))
    }

    @MainActor
    func testTheNoticeOfAProjectTheDeviceNeverNamedHasNoName() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])

        context.closeSpace("s1", name: nil)

        XCTAssertTrue(context.lostSpace.isShown)
        XCTAssertNil(context.lostSpace.projectName)
        XCTAssertEqual(LostSpaceNotice(presentation: context.lostSpace).sentence, Text("project.lost.unnamed"))
    }

    @MainActor
    func testNothingClosesUnderTheWakeGuardAndTheSpaceClosesOnceItIsGone() {
        let (context, stack) = makeStack(holding: [space, .inbox(tab: .overview)])
        var requested: [AppTab] = []
        let subscription = context.tabRequests.sink { requested.append($0) }
        context.closeSpace("s1", name: nil)
        context.isBlocked = true
        stack.navigator.pop()

        context.closeLostSpaces()

        XCTAssertFalse(context.lostSpace.isShown, "No notice may show above the wake guard")
        XCTAssertEqual(stack.top, space)

        context.isBlocked = false

        XCTAssertTrue(context.lostSpace.isShown)
        XCTAssertEqual(requested, [.overview])
        XCTAssertNil(stack.top)
        subscription.cancel()
    }

    @MainActor
    func testANewScreenOfASpaceThePersonIsInvitedToAgainStaysOpenUntilTheSpaceIsLostAgain() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])
        context.closeSpace("s1", name: nil)
        let calendar = NavigatorStackAdapter(Navigator(configuration: .init()))
        context.register(calendar, for: .calendar)

        context.push(space, in: .calendar)
        context.closeLostSpaces()

        XCTAssertEqual(calendar.top, space)
        XCTAssertFalse(context.lostSpace.isShown)

        context.closeSpace("s1", name: nil)

        XCTAssertNil(calendar.top)
        XCTAssertTrue(context.lostSpace.isShown)
    }

    @MainActor
    func testTheEndOfTheSessionForgetsTheLostSpaces() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])
        context.closeSpace("s1", name: nil)

        context.reset()
        let next = NavigatorStackAdapter(Navigator(configuration: .init()))
        next.push(space)
        context.register(next, for: .overview)

        XCTAssertEqual(next.top, space)
        XCTAssertFalse(context.lostSpace.isShown)
    }

    @MainActor
    func testAStackKeepsWhatItHoldsWhenItsRootAppearsUnderASheetWithItsOwnStack() {
        let (context, stack) = makeStack(holding: [space])
        context.cover(.overview, with: Navigator(configuration: .init()))
        let sheet = context.stack(for: .overview)

        context.register(stack.navigator, for: .overview)

        XCTAssertTrue(context.stack(for: .overview) === sheet, "The sheet's stack must stay the tab's")
        XCTAssertEqual(context.layers(of: .overview).count, 2)
    }

    /// An event's sheet hides its page's own stack while it shows its Podrobnosti, and shows it again.
    @MainActor
    func testAPersonalPageInASheetOfTheSpaceKeepsItOpenOnlyWhileTheSheetShowsItsPages() {
        for isShown in [true, false] {
            let (context, stack) = makeStack(holding: [])
            context.presentSheet(.details(ItemDetailsTarget(kind: .event, id: "e1", space: "s1")), from: .overview)
            let sheet = Navigator(configuration: .init())
            context.cover(.overview, with: sheet)
            context.push(.inbox(tab: .overview), in: .overview)
            context.showPages(false, of: sheet, in: .overview)
            context.showPages(isShown, of: sheet, in: .overview)

            context.closeSpace("s1", name: nil)

            XCTAssertEqual(stack.presented != nil, isShown)
            XCTAssertEqual(context.lostSpace.isShown, !isShown)
        }
    }

    @MainActor
    func testATabGetsItsStackBackWhicheverOfTwoSheetsThatCloseTogetherGoesFirst() {
        for isLowerFirst in [true, false] {
            let (context, stack) = makeStack(holding: [])
            let lower = Navigator(configuration: .init())
            let upper = Navigator(configuration: .init())
            context.cover(.overview, with: lower)
            context.cover(.overview, with: upper)

            context.cover(.overview, with: lower)
            for sheet in isLowerFirst ? [lower, upper] : [upper, lower] { context.uncover(.overview, from: sheet) }

            XCTAssertTrue(context.stack(for: .overview) === stack, "lower first: \(isLowerFirst)")
            XCTAssertEqual(context.layers(of: .overview).count, 1)
        }
    }
}

// MARK: - Helpers
private extension LostSpaceNavigationTests {

    var space: AppDestination { .space(spaceId: "s1", name: "Family", tab: .overview) }

    /// A context whose Overview tab has a stack that holds `destinations`, outside any window.
    @MainActor
    func makeStack(holding destinations: [AppDestination]) -> (NavigationContext, NavigatorStackAdapter) {
        let context = NavigationContext()
        let stack = NavigatorStackAdapter(Navigator(configuration: .init()))
        context.register(stack, for: .overview)
        destinations.forEach { context.push($0, in: .overview) }
        return (context, stack)
    }
}
