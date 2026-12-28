import Combine
import CoreKit
import XCTest

@testable import Alldots

/// The routes of the notes screen and of the profile sheet: which stack they reach and how.
final class NotesAndAccountNavigationTests: XCTestCase {

    // MARK: - Notes
    @MainActor
    func testASubpageOpensAnotherNotesPageWithTheTitlesAboveIt() {
        let context = NavigationContext()
        let calendar = RouteStackSpy()
        context.register(calendar, for: .calendar)
        let router = AppNotesRouter(context: context, tab: .calendar)
        router.showPage(itemId: "page-1", trail: ["Notes", "Trip"], focusTitle: true)
        XCTAssertEqual(
            calendar.pushed,
            [.notes(itemId: "page-1", tab: .calendar, trail: ["Notes", "Trip"], focusTitle: true)]
        )
    }

    // MARK: - Profile
    @MainActor
    func testARowOfTheProfileAppendsItsPageToTheSheetsOwnStackOnce() {
        let path = AccountPath()
        let router = AppAccountRouter(path: path, context: NavigationContext(), dismissSheet: {}, requestPermission: {})
        router.show(.devices)
        router.show(.devices)
        router.show(.trash)
        XCTAssertEqual(path.pages, [.page(.devices), .page(.trash)])
        router.show(.devices)
        XCTAssertEqual(
            path.pages,
            [.page(.devices), .page(.trash), .page(.devices)],
            "Only the page on top is not pushed again"
        )
    }

    @MainActor
    func testTheModulesRowAppendsItsPageToTheSheetsOwnStackWithoutClosingTheSheet() {
        let context = NavigationContext()
        let overview = RouteStackSpy()
        context.register(overview, for: .overview)
        let path = AccountPath()
        var dismissals = 0
        let router = AppAccountRouter(
            path: path,
            context: context,
            dismissSheet: { dismissals += 1 },
            requestPermission: {}
        )
        router.show(.modules)
        router.show(.modules)
        XCTAssertEqual(path.pages, [.page(.modules)])
        XCTAssertEqual(dismissals, 0)
        XCTAssertTrue(overview.pushed.isEmpty, "The modules are a page of the sheet, not of the Overview stack")
    }

    @MainActor
    func testTheRealSceneOpensTheProfileSheetOnTheModulesPage() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        let overview = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)

        scene.navigation.presentSheet(.profile(opening: [.page(.modules)]), from: .overview)

        XCTAssertEqual(
            overview.navigator.presentingSheetOrCover as? AppDestination,
            .profile(opening: [.page(.modules)])
        )
        try await eventually { window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "The window must show the profile sheet on the modules page")
        #if os(iOS)
            try await eventually { window.sheetTitle == "Modules" }
            XCTAssertEqual(window.sheetTitle, "Modules")
        #endif
        window.close()
    }

    @MainActor
    func testTheInternetAccountsAndAnAccountArePagesOfTheSheetsOwnStack() {
        let context = NavigationContext()
        let overview = RouteStackSpy()
        context.register(overview, for: .overview)
        let path = AccountPath()
        var dismissals = 0
        var permissionRequests = 0
        let router = AppAccountRouter(
            path: path,
            context: context,
            dismissSheet: { dismissals += 1 },
            requestPermission: { permissionRequests += 1 }
        )
        router.show(.internetAccounts)
        router.showInternetAccount(accountId: "m1")
        router.showInternetAccount(accountId: "m1")
        router.requestNotificationPermission()
        XCTAssertEqual(path.pages, [.page(.internetAccounts), .internetAccount(accountId: "m1")])
        XCTAssertEqual(dismissals, 0)
        XCTAssertEqual(permissionRequests, 1)
        XCTAssertTrue(overview.pushed.isEmpty, "The accounts are not on the Overview stack any more")
    }

    @MainActor
    func testTheSempStatusRowClosesTheSheetAndOpensTheStatusOnTheOverviewStack() {
        let context = NavigationContext()
        let overview = RouteStackSpy()
        context.register(overview, for: .overview)
        let path = AccountPath()
        var dismissals = 0
        let router = AppAccountRouter(
            path: path,
            context: context,
            dismissSheet: { dismissals += 1 },
            requestPermission: {}
        )
        var requested: [AppTab] = []
        let subscription = context.tabRequests.sink { requested.append($0) }
        router.show(.sempStatus)
        XCTAssertEqual(dismissals, 1)
        XCTAssertEqual(overview.pushed, [.sempStatus])
        XCTAssertEqual(requested, [.overview], "The Overview tab must be shown, whichever tab the sheet covered")
        XCTAssertTrue(path.pages.isEmpty, "The status is not a page of the sheet's own stack")
        subscription.cancel()
    }

    @MainActor
    func testTheModuleRowClosesTheSheetAndOpensTheAppBlockingSettingsOnTheOverviewStack() {
        let context = NavigationContext()
        let overview = RouteStackSpy()
        context.register(overview, for: .overview)
        let path = AccountPath(pages: [.page(.modules)])
        var dismissals = 0
        let router = AppAccountRouter(
            path: path,
            context: context,
            dismissSheet: { dismissals += 1 },
            requestPermission: {}
        )
        var requested: [AppTab] = []
        let subscription = context.tabRequests.sink { requested.append($0) }
        router.showAppBlockingSettings()
        XCTAssertEqual(dismissals, 1)
        XCTAssertEqual(overview.pushed, [.appBlockingSettings])
        XCTAssertEqual(requested, [.overview])
        subscription.cancel()
    }
}

// MARK: - Spies
@MainActor
private final class RouteStackSpy: StackNavigating {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []

    // MARK: - Protocol conformance
    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
