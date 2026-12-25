import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A subpage in the notes of a project opens from the project's screen under the project's title, and going back
    /// shows the project with the subpage again. It needs the project the test server seeds, so it is skipped without
    /// that server.
    @MainActor
    func testASubpageOpensFromTheNotesOfAProjectAndGoesBackToIt() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The project with a subpage exists on the test server only")
        let app = XCUIApplication()
        app.launchSignedIn()
        let allProjects = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "allProjects"].firstMatch
        XCTAssertTrue(allProjects.waitForExistence(timeout: 15), "The Overview must offer all projects")
        allProjects.tap()
        let project = Self.named(UITestServer.ownProjectName, under: CollectionsIdentifiers.rowPrefix, in: app)
        XCTAssertTrue(project.waitForExistence(timeout: 15), "Projects must list the seeded project")
        project.tap()

        let subpage = Self.named(UITestServer.subpageTitle, under: NoteEditorIdentifiers.pageLink(""), in: app)
        XCTAssertTrue(subpage.waitForExistence(timeout: 15), "The notes of the project must show its subpage")
        let aboveTabBar = app.windows.firstMatch.frame.height * 0.8
        for _ in 0..<5 where !(subpage.isHittable && subpage.frame.maxY < aboveTabBar) { app.swipeUp() }
        subpage.tap()

        let trail = app.descendants(matching: .any)[NoteEditorIdentifiers.breadcrumb].firstMatch
        XCTAssertTrue(trail.waitForExistence(timeout: 15), "The tap must open the page of the subpage")
        XCTAssertEqual(trail.label, "\(UITestServer.ownProjectName) › \(UITestServer.subpageTitle)")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(trail.waitForNonExistence(timeout: 10), "Going back must leave the subpage")
        XCTAssertTrue(subpage.waitForExistence(timeout: 10), "...and show the project's notes again")
    }

    // MARK: - Helpers
    /// The first element whose identifier begins with `prefix` and whose label contains `name`.
    @MainActor
    private static func named(_ name: String, under prefix: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", prefix, name))
            .firstMatch
    }
}
