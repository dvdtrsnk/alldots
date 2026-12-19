import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The Spaces row of the profile sheet opens the page of the person's spaces, and a space's row, when the person
    /// has one, opens its settings. It reads and changes nothing. It needs a signed-in session, so it is skipped on a
    /// fresh simulator, and a server that answers `/api/spaces`, so it is skipped where the page shows its failure.
    @MainActor
    func testTheSpacesRowOfTheProfileSheetOpensTheSpacesAndTheSettingsOfOne() throws {
        let app = XCUIApplication()
        app.launch()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        let row = app.descendants(matching: .any)[AccountIdentifiers.profileRowPrefix + "spaces"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The profile sheet must offer the Spaces row")
        row.tap()

        let screen = app.descendants(matching: .any)[SpacesIdentifiers.spacesScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The Spaces row must open the Spaces page")
        let create = app.descendants(matching: .any)[SpacesIdentifiers.spacesCreate].firstMatch
        try XCTSkipUnless(create.waitForExistence(timeout: 15), "The server has none, so the page shows its failure")

        let spaceRows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", SpacesIdentifiers.spacesRowPrefix))
        try XCTSkipUnless(spaceRows.firstMatch.exists, "The person has no space, so there are no settings to open")
        spaceRows.firstMatch.tap()
        let settings = app.descendants(matching: .any)[SpacesIdentifiers.settingsScreen].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "A space's row must open its settings")
    }
}
