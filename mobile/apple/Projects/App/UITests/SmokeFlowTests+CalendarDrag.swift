import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// An event dragged to another time stays held where it lands without its menu, as in the system Calendar, and a
    /// long press then shows the menu again. The test makes an event of its own and deletes it from that menu, so it
    /// leaves the Calendar as it found it. It needs a signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testADroppedEventStaysHeldWithoutItsMenuUntilALongPress() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Calendar")
        let calendarTab = app.tabBars.firstMatch.buttons.element(boundBy: 1)
        XCTAssertTrue(calendarTab.waitForExistence(timeout: 10), "The tab bar must offer the Calendar")
        calendarTab.tap()
        let add = app.descendants(matching: .any)["calendar.newItem"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10), "The Calendar must offer a new item")
        add.tap()
        let title = "Smoke drag \(UUID().uuidString.prefix(8))"
        let field = app.descendants(matching: .any)["newItem.title"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "The new item must take a title")
        field.tap()
        field.typeText(title)
        app.descendants(matching: .any)["newItem.add"].firstMatch.tap()

        let block = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "calendar.item.", title))
            .firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 15), "The new event must show on the day")
        // The block is made at the time of day it runs at, which the day may open above or below, so the day is
        // scrolled to it, clear of the tab bar.
        let top = app.frame.height * 0.2
        let bottom = app.frame.height * 0.7
        for _ in 0..<8 where !(block.isHittable && block.frame.minY > top && block.frame.maxY < bottom) {
            if block.frame.maxY <= top { app.swipeDown() } else { app.swipeUp() }
        }
        let before = block.frame
        XCTAssertTrue(
            app.frame.contains(CGPoint(x: before.midX, y: before.midY)),
            "Today must open around the present time, where the new event starts"
        )
        // Towards the middle of the screen, so the block stays on the day wherever it was made.
        let travel: CGFloat = before.midY > app.frame.midY ? -120 : 120
        let grip = block.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        grip.press(forDuration: 1.2, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: travel)),
                   withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(
            Self.becomes { abs(block.frame.minY - before.minY) > 40 },
            "The event must move to where it was dropped"
        )

        // The menu is found by its Delete, which every item's menu has.
        let delete = app.descendants(matching: .any)["calendar.menu.delete"].firstMatch
        XCTAssertFalse(delete.waitForExistence(timeout: 2), "A drop leaves the event held without its menu")
        block.press(forDuration: 1.2)
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "A long press must show the menu again")
        delete.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: block)
        wait(for: [gone], timeout: 15)
    }

    // MARK: - Helpers
    /// Whether `condition` holds within fifteen seconds, checked every half second.
    @MainActor
    private static func becomes(_ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        return condition()
    }
}
