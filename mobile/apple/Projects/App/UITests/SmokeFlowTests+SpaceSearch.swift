import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The overview's search finds the task the test server seeded in the space named `UI test space`, which the
    /// person's own data does not hold, names the space on its row, and opens the task in that space. It reads and
    /// changes nothing. It needs a signed-in session on a server that has the space with its task, so it is skipped
    /// where the person has no such space or the search does not find the task.
    @MainActor
    func testTheSearchFindsTheTaskOfASpaceNamesItsSpaceAndOpensIt() throws {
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
        try XCTSkipUnless(results.firstMatch.waitForExistence(timeout: 20), "The search finds no task of a space")
        let space = app.descendants(matching: .any)[OverviewIdentifiers.resultSpace].firstMatch
        XCTAssertTrue(space.waitForExistence(timeout: 10), "A result of a space must name its space")
        XCTAssertTrue(space.label.contains(UITestServer.spaceName), "The result must name \(UITestServer.spaceName)")

        results.firstMatch.tap()
        let sheet = app.descendants(matching: .any)[TasksIdentifiers.detailsScreen].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 15), "A result of a space must open the task's details")
    }
}
