import XCTest

/// The collection search against the behaviour of the system search in Reminders. Every test creates a person with a
/// unique name, searches for it and deletes it again, and needs a signed-in session, so it is skipped on a fresh
/// simulator.
extension SmokeFlowTests {

    // MARK: - Tests
    /// Typing narrows the rows, a query without a match keeps the keyboard, and deleting every character brings the
    /// rows back.
    @MainActor
    func testCollectionSearchNarrowsKeepsFocusWithoutMatchAndRestoresRows() throws {
        let app = XCUIApplication()
        let token = try Self.openPeopleWithNewPerson(app)
        let unfiltered = Self.rowCount(app)
        let field = try Self.openSearch(app)

        field.typeText(token)
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1), "Only the person that matches the query may stay")

        field.typeText("-no-match")
        XCTAssertTrue(Self.waitForRowCount(app, equals: 0), "A query without a match must show no rows")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "A query without a match must keep the keyboard")
        field.typeText("!")
        XCTAssertTrue(field.exists, "The field must keep taking text after a query without a match")

        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: token.count + 10))
        XCTAssertTrue(
            Self.waitForRowCount(app, equals: unfiltered),
            "Deleting the whole query must bring every row back"
        )
        XCTAssertTrue(app.keyboards.firstMatch.exists, "Deleting the query must keep the keyboard")

        try Self.closeSearchAndDelete(app, person: token)
    }

    /// Going back from an opened result returns to the search with its keyboard, and the field and its close button
    /// sit above the keyboard.
    @MainActor
    func testCollectionSearchStaysAboveKeyboardAfterOpeningAResultAndGoingBack() throws {
        let app = XCUIApplication()
        let token = try Self.openPeopleWithNewPerson(app)
        let field = try Self.openSearch(app)
        field.typeText(token)
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1))

        Self.rows(app).firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen].waitForExistence(timeout: 15))
        app.navigationBars.buttons.element(boundBy: 0).tap()

        XCTAssertTrue(field.waitForExistence(timeout: 15), "Going back must return to the search")
        XCTAssertEqual(field.value as? String, token, "Going back must keep the query")
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1), "Going back must keep the results")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "Going back must bring the keyboard back")
        let close = app.buttons[CollectionsIdentifiers.closeSearch].firstMatch
        XCTAssertTrue(close.isHittable, "The close button must not be covered")
        Self.assertAboveKeyboard(field, keyboard)
        Self.assertAboveKeyboard(close, keyboard)

        try Self.closeSearchAndDelete(app, person: token)
    }

    /// A back swipe let go halfway keeps the opened result without the keyboard, which returns once the person really
    /// goes back.
    @MainActor
    func testCollectionSearchKeyboardWaitsForACancelledBackSwipe() throws {
        let app = XCUIApplication()
        let token = try Self.openPeopleWithNewPerson(app)
        let field = try Self.openSearch(app)
        field.typeText(token)
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1))
        Self.rows(app).firstMatch.tap()
        let item = app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen]
        XCTAssertTrue(item.waitForExistence(timeout: 15))
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10), "An opened result must lower the keyboard")

        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        let third = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: third, withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertFalse(keyboard.waitForExistence(timeout: 3), "A cancelled back swipe must not raise the keyboard")
        XCTAssertTrue(item.isHittable, "A cancelled back swipe must keep the result open")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(field.waitForExistence(timeout: 15), "Going back must return to the search")
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "Going back must bring the keyboard back")

        try Self.closeSearchAndDelete(app, person: token)
    }

    /// Submitting keeps the results, lowers the keyboard and leaves the close button free of the Semp bubble.
    @MainActor
    func testCollectionSearchSubmitKeepsResultsAndLeavesCloseButtonUncovered() throws {
        let app = XCUIApplication()
        let token = try Self.openPeopleWithNewPerson(app)
        let field = try Self.openSearch(app)
        field.typeText(token + "\n")

        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10), "Submitting must lower the keyboard")
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1), "Submitting must keep the results")
        let close = app.buttons[CollectionsIdentifiers.closeSearch].firstMatch
        XCTAssertTrue(close.isHittable, "The close button must be reachable once the keyboard is down")
        XCTAssertFalse(
            app.descendants(matching: .any)[SempIdentifiers.bubble].firstMatch.isHittable,
            "The Semp bubble must step aside from the search bar"
        )

        field.tap()
        XCTAssertTrue(
            app.keyboards.firstMatch.waitForExistence(timeout: 10),
            "Tapping the field must raise the keyboard"
        )
        XCTAssertEqual(field.value as? String, token)

        try Self.closeSearchAndDelete(app, person: token)
    }

    /// Closing a search that has text clears it, lowers the keyboard and shows every row.
    @MainActor
    func testCollectionSearchClosedWithTextShowsEveryRowAndOpensEmpty() throws {
        let app = XCUIApplication()
        let token = try Self.openPeopleWithNewPerson(app)
        let unfiltered = Self.rowCount(app)
        let field = try Self.openSearch(app)
        field.typeText(token)
        XCTAssertTrue(Self.waitForRowCount(app, equals: 1))

        app.buttons[CollectionsIdentifiers.closeSearch].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
        XCTAssertTrue(Self.waitForRowCount(app, equals: unfiltered), "Closing must show every row again")

        let reopened = try Self.openSearch(app)
        XCTAssertTrue(Self.isEmpty(reopened), "A reopened search must start empty")

        try Self.closeSearchAndDelete(app, person: token)
    }

    // MARK: - Helpers
    /// Opens People, creates a person with a unique name, returns to the list and answers that name's token.
    @MainActor
    private static func openPeopleWithNewPerson(_ app: XCUIApplication) throws -> String {
        app.launch()
        let people = app.descendants(matching: .any)[OverviewIdentifiers.collectionPrefix + "people"].firstMatch
        try XCTSkipUnless(people.waitForExistence(timeout: 15), "The app is signed out, so it has no people")
        scrollUntilHittable(people, in: app)
        people.tap()

        let add = app.descendants(matching: .any)[CollectionsIdentifiers.addButton].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 15), "People must offer a new person")
        add.tap()
        let name = app.textFields[CollectionsIdentifiers.newItemField].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        let token = "uis" + UUID().uuidString.prefix(8).lowercased()
        name.typeText(token)
        app.buttons[CollectionsIdentifiers.newItemSave].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen].waitForExistence(timeout: 15))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons[CollectionsIdentifiers.searchButton].firstMatch.waitForExistence(timeout: 15))
        return token
    }

    @MainActor
    private static func openSearch(_ app: XCUIApplication) throws -> XCUIElement {
        let search = app.buttons[CollectionsIdentifiers.searchButton].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        search.tap()
        let field = app.textFields[CollectionsIdentifiers.searchField].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "Search must show its field")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "Search must raise the keyboard")
        return field
    }

    /// An empty field reports either no text or its placeholder, depending on whether it has the focus.
    @MainActor
    static func isEmpty(_ field: XCUIElement) -> Bool {
        let value = field.value as? String
        return value == nil || value == "" || value == field.placeholderValue
    }

    @MainActor
    private static func rows(_ app: XCUIApplication) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.rowPrefix)
        )
    }

    @MainActor
    private static func rowCount(_ app: XCUIApplication) -> Int {
        rows(app).count
    }

    @MainActor
    private static func waitForRowCount(_ app: XCUIApplication, equals count: Int, timeout: TimeInterval = 10) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if rowCount(app) == count { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return rowCount(app) == count
    }

    @MainActor
    private static func assertAboveKeyboard(_ element: XCUIElement, _ keyboard: XCUIElement) {
        XCTAssertLessThanOrEqual(
            element.frame.maxY,
            keyboard.frame.minY + 1,
            "\(element.identifier) must sit above the keyboard, not under it"
        )
    }

    /// Closes the search and deletes the person the test created.
    @MainActor
    private static func closeSearchAndDelete(_ app: XCUIApplication, person token: String) throws {
        let close = app.buttons[CollectionsIdentifiers.closeSearch].firstMatch
        if close.exists { close.tap() }
        XCTAssertTrue(app.buttons[CollectionsIdentifiers.searchButton].firstMatch.waitForExistence(timeout: 10))
        let row = app.descendants(matching: .any).matching(
            NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                CollectionsIdentifiers.rowPrefix,
                token
            )
        ).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        let delete = app.descendants(matching: .any)[CollectionsIdentifiers.deleteButton].firstMatch
        scrollUntilHittable(delete, in: app)
        delete.tap()
        app.alerts.buttons[CollectionsIdentifiers.deleteConfirm].firstMatch.tap()
        XCTAssertTrue(
            app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen].waitForNonExistence(timeout: 15),
            "The person must close once deleted"
        )
    }

    @MainActor
    private static func scrollUntilHittable(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<10 where !element.isHittable {
            app.swipeUp()
        }
    }
}
