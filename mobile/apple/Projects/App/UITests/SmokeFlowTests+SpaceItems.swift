import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A new event put into the shared project by its project field is an event of that project and shows in the
    /// calendar. The test deletes the event from its menu, so it leaves the project as it found it. It needs a
    /// signed-in session on a server that has the shared project, so it is skipped on a fresh simulator.
    @MainActor
    func testAnEventPutIntoASharedProjectShowsInTheCalendar() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let calendarTab = app.descendants(matching: .any)[AppIdentifiers.calendarTab].firstMatch
        try XCTSkipUnless(calendarTab.waitForExistence(timeout: 15), "The app is signed out, so it has no Calendar")
        calendarTab.tap()
        let add = app.descendants(matching: .any)["calendar.newItem"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10), "The Calendar must offer a new item")
        add.tap()

        let title = "Smoke shared \(UUID().uuidString.prefix(8))"
        let field = app.descendants(matching: .any)["newItem.title"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "The new item must take a title")
        field.tap()
        field.typeText(title)

        let projectRow = app.descendants(matching: .any)["newItem.project"].firstMatch
        XCTAssertTrue(projectRow.waitForExistence(timeout: 15), "The new event must offer its project")
        projectRow.tap()
        let option = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                "newItem.project.",
                UITestServer.sharedProjectName
            ))
            .firstMatch
        app.scrollUntilHittable(option)
        XCTAssertTrue(option.exists, "The projects must list \(UITestServer.sharedProjectName)")
        option.tap()
        let addButton = app.descendants(matching: .any)["newItem.add"].firstMatch
        XCTAssertTrue(addButton.waitForExistence(timeout: 5), "The new event must offer to be added")
        addButton.tap()

        let block = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "calendar.item.", title))
            .firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 15), "The new event must show on the day")
        block.press(forDuration: 1.2)
        let delete = app.descendants(matching: .any)["calendar.menu.delete"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "The event must offer its menu so the test can delete it")
        delete.tap()
        XCTAssertTrue(block.waitForNonExistence(timeout: 15), "The deleted event must leave the calendar")
    }
}
