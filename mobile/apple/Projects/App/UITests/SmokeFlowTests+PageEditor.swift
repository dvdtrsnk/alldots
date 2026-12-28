import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// Text typed into a person's page and saved at once is kept whole. The test creates the person and deletes it
    /// again. XCUITest types slower than a person can, so this guards the save, not the timing of fast typing. It
    /// needs a signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testAPageTypedAndSavedAtOnceIsSavedWhole() throws {
        let typed = "abcdefghijklmnop"
        let app = XCUIApplication()
        app.launchSignedIn()
        try Self.openPeople(app)

        let add = app.descendants(matching: .any)[CollectionsIdentifiers.addButton].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 15), "People must offer a new person")
        add.tap()
        let name = app.textFields[CollectionsIdentifiers.newItemField].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10), "The new person must ask for a name")
        name.typeText("UI test page \(UUID().uuidString.prefix(8))")
        app.buttons[CollectionsIdentifiers.newItemSave].firstMatch.tap()

        let edit = app.descendants(matching: .any)[CollectionsIdentifiers.pageEditor].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 15), "The new person must open with its page editor")
        Self.scrollUntilHittable(edit, in: app)
        edit.tap()
        let text = app.textViews[CollectionsIdentifiers.pageEditorText].firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10), "The page editor must open")
        text.tap()
        text.typeText(typed)
        app.buttons[CollectionsIdentifiers.pageEditorSave].firstMatch.tap()

        let saved = app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen].staticTexts[typed].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 15), "The page must show every typed character once saved")

        let delete = app.descendants(matching: .any)[CollectionsIdentifiers.deleteButton].firstMatch
        Self.scrollUntilHittable(delete, in: app)
        delete.tap()
        let confirm = app.alerts.buttons[CollectionsIdentifiers.deleteConfirm].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 15), "Deleting the person must ask for confirmation")
        confirm.tap()
        XCTAssertTrue(
            app.descendants(matching: .any)[CollectionsIdentifiers.itemScreen].waitForNonExistence(timeout: 15),
            "The person must close once deleted"
        )
    }

    /// Search opens with keyboard focus, survives submission, and closes back to its toolbar entry.
    @MainActor
    func testCollectionSearchOpensSubmitsClosesAndReopens() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        try Self.openPeople(app)
        let search = app.buttons[CollectionsIdentifiers.searchButton].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 15))
        search.tap()
        let field = app.textFields[CollectionsIdentifiers.searchField].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field.typeText("collection search no match\n")
        XCTAssertTrue(field.exists)
        let close = app.buttons[CollectionsIdentifiers.closeSearch].firstMatch
        XCTAssertTrue(close.exists)
        close.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertTrue(Self.isEmpty(field))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field.typeText("x")
        close.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(field.waitForNonExistence(timeout: 10))
        XCTAssertTrue(search.waitForExistence(timeout: 10))
    }

    // MARK: - Helpers
    /// Opens People from the Overview of the launched app, and skips the test only when nobody is signed in. The
    /// Overview makes its rows as they come on screen, so the row of People shows once the list is scrolled to it,
    /// however many projects are pinned above it.
    @MainActor
    static func openPeople(_ app: XCUIApplication) throws {
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no people")
        let people = app.descendants(matching: .any)[OverviewIdentifiers.collectionPrefix + "people"].firstMatch
        let aboveTabBar = app.windows.firstMatch.frame.height * 0.8
        for _ in 0..<10 where !(people.exists && people.isHittable && people.frame.maxY < aboveTabBar) {
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(people.exists, "The Overview of a signed-in person must offer People")
        people.tap()
    }

    /// Swipes the screen up until `element` can be tapped, at most ten times.
    @MainActor
    private static func scrollUntilHittable(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<10 where !element.isHittable {
            app.swipeUp()
        }
    }
}
