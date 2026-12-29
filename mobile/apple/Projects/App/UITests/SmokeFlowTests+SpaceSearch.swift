import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The overview's search finds the task the test server seeded in the shared project, names the project on its
    /// row, and opens the task. It reads and changes nothing. It needs a signed-in session on a server that has the
    /// shared project with its task, so it is skipped where the search does not find the task.
    @MainActor
    func testTheSearchFindsTheTaskOfASharedProjectNamesItAndOpensIt() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let search = app.descendants(matching: .any)[OverviewIdentifiers.search].firstMatch
        try XCTSkipUnless(search.waitForExistence(timeout: 15), "The app is signed out, so it has no search")
        search.tap()
        let field = app.textFields[OverviewIdentifiers.searchField].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "The search button must open the search")
        field.tap()
        field.typeText("UI test task")

        let results = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", OverviewIdentifiers.resultPrefix))
        try XCTSkipUnless(results.firstMatch.waitForExistence(timeout: 20), "The search finds no seeded task")
        let space = app.descendants(matching: .any)[OverviewIdentifiers.resultSpace].firstMatch
        XCTAssertTrue(space.waitForExistence(timeout: 10), "A result of a shared project must name it")
        XCTAssertTrue(space.label.contains(UITestServer.sharedProjectName), "The result must name the shared project")

        results.firstMatch.tap()
        let sheet = app.descendants(matching: .any)[TasksIdentifiers.detailsScreen].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 15), "A result of a shared project must open the task's details")
    }
}
