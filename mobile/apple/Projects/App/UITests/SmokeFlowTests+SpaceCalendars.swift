import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The calendars sheet of the Calendar lists, below the person's own calendars, a section named by each shared
    /// project, with its calendar in it. It reads and changes nothing. It needs a signed-in session on a server that
    /// has the shared project, so it is skipped on a fresh simulator.
    @MainActor
    func testTheCalendarsSheetListsASectionForEachSharedProject() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let calendarTab = app.descendants(matching: .any)[AppIdentifiers.calendarTab].firstMatch
        try XCTSkipUnless(calendarTab.waitForExistence(timeout: 15), "The app is signed out, so it has no Calendar")
        calendarTab.tap()
        let calendars = app.descendants(matching: .any)["calendar.calendars"].firstMatch
        XCTAssertTrue(calendars.waitForExistence(timeout: 10), "The Calendar must offer its calendars")
        calendars.tap()

        let section = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                "calendars.space.",
                UITestServer.sharedProjectName
            ))
            .firstMatch
        let list = app.descendants(matching: .any)["calendars.screen"].firstMatch
        var swipes = 0
        while !section.waitForExistence(timeout: 3), swipes < 5 {
            list.swipeUp()
            swipes += 1
        }
        XCTAssertTrue(
            section.exists,
            "The calendars sheet must list a section for the shared project \(UITestServer.sharedProjectName)"
        )
    }
}
