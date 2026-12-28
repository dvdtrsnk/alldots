import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The event of the shared project that the test server seeded for today opens from the Calendar in a sheet whose
    /// switch shows the event's page: it is the page of the event, and its owner may add a task to it. Reading the page
    /// makes it, on the server this run started alone. It needs the test server of the runner, so it is skipped
    /// without one.
    @MainActor
    func testTheSeededEventOfTheSharedProjectOpensFromTheCalendarOnItsPage() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let calendarTab = app.descendants(matching: .any)[AppIdentifiers.calendarTab].firstMatch
        XCTAssertTrue(calendarTab.waitForExistence(timeout: 30), "The app must sign in to the test server")
        calendarTab.tap()

        let block = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                "calendar.item.",
                UITestServer.eventTitle
            ))
            .firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 30), "The Calendar must show the seeded event today")
        block.tap()

        let pageSwitch = app.descendants(matching: .any)[AppIdentifiers.eventSheetSwitch].firstMatch
        XCTAssertTrue(
            pageSwitch.waitForExistence(timeout: 15),
            "The event of a shared project must offer its page beside Podrobnosti"
        )
        pageSwitch.buttons.element(boundBy: 1).tap()

        let page = app.descendants(matching: .any)[RecordingsIdentifiers.meetingScreen].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 20), "The switch must show the page of the event")
        let newTask = app.descendants(matching: .any)[RecordingsIdentifiers.newTask].firstMatch
        XCTAssertTrue(newTask.waitForExistence(timeout: 20), "The page of the owner's event must offer a new task")
    }
}
