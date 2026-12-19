import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A new event put on the calendar of the space named `UI test space` is that space's event: it shows in the
    /// calendar under the key of a space's item, `<spaceId>:<id>`. The test deletes the event from its menu, so it
    /// leaves the space as it found it. It needs a signed-in session on a server that has the space, so it is skipped
    /// on a fresh simulator.
    @MainActor
    func testAnEventPutOnTheCalendarOfASpaceShowsInTheCalendarAsTheSpacesEvent() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let calendarTab = app.descendants(matching: .any)[AppIdentifiers.calendarTab].firstMatch
        try XCTSkipUnless(calendarTab.waitForExistence(timeout: 15), "The app is signed out, so it has no Calendar")
        calendarTab.tap()
        let add = app.descendants(matching: .any)["calendar.newItem"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10), "The Calendar must offer a new item")
        add.tap()

        let title = "Smoke space \(UUID().uuidString.prefix(8))"
        let field = app.descendants(matching: .any)["newItem.title"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "The new item must take a title")
        field.tap()
        field.typeText(title)

        let calendarRow = app.descendants(matching: .any)["newItem.calendar"].firstMatch
        XCTAssertTrue(calendarRow.waitForExistence(timeout: 15), "The new event must offer its calendars")
        calendarRow.tap()
        let option = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                "newItem.calendar.option.",
                UITestServer.spaceName
            ))
            .firstMatch
        let chooser = app.descendants(matching: .any)["newItem.calendar.chooser"].firstMatch
        var swipes = 0
        while !option.waitForExistence(timeout: 3), swipes < 5 {
            chooser.swipeUp()
            swipes += 1
        }
        XCTAssertTrue(
            option.exists,
            "The calendars must list the calendar of the space named \(UITestServer.spaceName)"
        )
        option.tap()
        app.descendants(matching: .any)["newItem.add"].firstMatch.tap()

        let block = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "calendar.item.", title))
            .firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 15), "The new event must show on the day")
        XCTAssertTrue(
            block.identifier.dropFirst("calendar.item.".count).contains(":"),
            "An event of a space is keyed by its space: \(block.identifier)"
        )

        block.press(forDuration: 1.2)
        let delete = app.descendants(matching: .any)["calendar.menu.delete"].firstMatch
        if delete.waitForExistence(timeout: 5) { delete.tap() }
    }
}
