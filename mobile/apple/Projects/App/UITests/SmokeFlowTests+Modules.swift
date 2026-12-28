import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The Modules row of the profile sheet opens the page that lists the app modules, each with its switch. It reads
    /// and changes nothing: no switch is tapped, because a switch that is off turns on at once. It needs a signed-in
    /// session, so it is skipped on a fresh simulator, and a server that answers `/api/app-modules`, so it is skipped
    /// where the page shows its failure state instead of the switches.
    @MainActor
    func testTheModulesRowOfTheProfileSheetOpensTheSwitchesOfTheAppModules() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        let row = app.descendants(matching: .any)[AccountIdentifiers.profileRowPrefix + "modules"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The profile sheet must offer the Modules row")
        row.tap()

        let screen = app.descendants(matching: .any)[AccountIdentifiers.modulesScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The Modules row must open the Modules page")
        let first = app.descendants(matching: .any)[AccountIdentifiers.modulesSwitchPrefix + "books"].firstMatch
        try XCTSkipUnless(
            first.waitForExistence(timeout: 15),
            "The server has no app modules, so the page shows its failure"
        )
        for key in ["movies", "recipes", "transcripts", "finance", "habits", "appBlocking"] {
            let element = app.descendants(matching: .any)[AccountIdentifiers.modulesSwitchPrefix + key].firstMatch
            XCTAssertTrue(element.exists, "The Modules page must offer the switch of \(key)")
        }
    }
}
