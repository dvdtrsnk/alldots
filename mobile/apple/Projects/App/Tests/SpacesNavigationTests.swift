import CoreKit
import XCTest

@testable import Alldots

/// The spaces page and the settings of a space are pages of the profile sheet's own stack, and a tapped notification
/// about a space opens the sheet on the spaces page.
final class SpacesNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheSettingsOfASpaceArePushedOverTheSpacesPageOnceAndClosedFromTheTop() {
        let path = AccountPath(pages: [.page(.spaces)])
        let router = AppSpacesRouter(path: path)

        router.showSettings(spaceId: "s1")
        router.showSettings(spaceId: "s1")
        XCTAssertEqual(path.pages, [.page(.spaces), .spaceSettings(spaceId: "s1")])

        router.closeSettings()
        XCTAssertEqual(path.pages, [.page(.spaces)])
    }

    @MainActor
    func testClosingTheSettingsLeavesAnotherPageOnTopAlone() {
        let path = AccountPath(pages: [.page(.spaces)])
        let router = AppSpacesRouter(path: path)

        router.closeSettings()

        XCTAssertEqual(path.pages, [.page(.spaces)])
    }

    @MainActor
    func testATappedNotificationAboutSpacesOrProjectsOpensTheProfileSheetOnTheSpacesPage() {
        let targets: [NotificationTarget] = [
            .spaces, .projectInvitations, .project(id: "p1", spaceId: "s1"), .projects
        ]
        for target in targets {
            let context = NavigationContext()
            let calendar = SpacesStackSpy()
            context.register(calendar, for: .calendar)

            context.open(target, chat: SempChatPresenter())

            XCTAssertEqual(calendar.sheets, [.profile(opening: [.page(.spaces)])], "\(target)")
        }
    }

    @MainActor
    func testTheRealSceneOpensTheProfileSheetOnTheSpacesPage() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        let overview = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)

        let opening: [ProfileSheetPage] = [.page(.spaces), .spaceSettings(spaceId: "s1")]

        scene.navigation.presentSheet(.profile(opening: opening), from: .overview)

        XCTAssertEqual(overview.navigator.presentingSheetOrCover as? AppDestination, .profile(opening: opening))
        try await eventually { window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "The window must show the profile sheet on the settings of the space")
        window.close()
    }
}

// MARK: - Spies
@MainActor
private final class SpacesStackSpy: StackNavigating {

    // MARK: - Properties
    var sheets: [AppDestination] = []

    // MARK: - Protocol conformance
    var top: AppDestination? { nil }

    func push(_ destination: AppDestination) {}

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
