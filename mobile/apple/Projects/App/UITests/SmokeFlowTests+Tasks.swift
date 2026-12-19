import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A task swiped away goes at once and the capsule under the list brings it back, as in Reminders. The test writes
    /// a task of its own and swipes it away again at the end, so it leaves the tasks as it found them. It needs a
    /// signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testATaskSwipedAwayComesBackFromTheUndoCapsule() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no tasks")
        let tasksRow = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "tasks"].firstMatch
        XCTAssertTrue(tasksRow.waitForExistence(timeout: 10), "The Overview must offer the tasks")
        tasksRow.tap()

        let add = app.descendants(matching: .any)[TasksIdentifiers.addRow].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 15), "The Tasks screen must offer a new task")
        add.tap()
        let title = "Smoke swipe \(UUID().uuidString.prefix(8))"
        let field = app.descendants(matching: .any)[TasksIdentifiers.editorTitle].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "The new task must take a title")
        field.typeText(title)
        app.descendants(matching: .any)[TasksIdentifiers.doneButton].firstMatch.tap()

        let task = app.staticTexts[title].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 15), "The new task must show in the list")
        swipeAway(task, in: app)
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: task)
        wait(for: [gone], timeout: 10)

        let undo = app.descendants(matching: .any)[TasksIdentifiers.undoButton].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 3), "The capsule must offer the deleted task back")
        undo.tap()
        XCTAssertTrue(task.waitForExistence(timeout: 15), "Undo must bring the task back")

        swipeAway(task, in: app)
        wait(for: [expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: task)], timeout: 10)
    }

    // MARK: - Helpers
    /// Swipes the row of `task` from its trailing edge and taps the Delete it shows.
    @MainActor
    private func swipeAway(_ task: XCUIElement, in app: XCUIApplication) {
        task.swipeLeft()
        let delete = app.buttons
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", TasksIdentifiers.deletePrefix))
            .firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "A swiped task must offer Delete")
        delete.tap()
    }
}
