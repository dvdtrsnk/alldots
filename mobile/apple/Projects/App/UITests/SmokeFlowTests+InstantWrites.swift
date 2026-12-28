import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A task's check shows the change at once, before the server could have answered, and shows it again when the
    /// check is tapped back. The time from the tap to the changed check is attached to the result. It needs a
    /// signed-in session with at least one task, so it is skipped without them.
    @MainActor
    func testATaskCheckedShowsItsNewStateAtOnce() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no tasks")
        let tasks = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 10), "The Overview must offer the tasks")
        tasks.tap()

        let check = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", TasksIdentifiers.checkPrefix))
            .firstMatch
        try XCTSkipUnless(check.waitForExistence(timeout: 15), "The task list holds no task")
        let identifier = check.identifier
        let mark = app.descendants(matching: .any)[identifier].firstMatch
        let before = mark.isSelected

        let checked = Self.tapUntilChanged(mark, from: before)
        let unchecked = Self.tapUntilChanged(mark, from: !before)

        let times = String(format: "%.0f ms, %.0f ms", checked * 1000, unchecked * 1000)
        add(XCTAttachment(string: "Tap to shown change: \(times)"))
        XCTAssertLessThan(checked, Self.instant, "Checking the task must show at once, took \(times)")
        XCTAssertLessThan(unchecked, Self.instant, "Unchecking the task must show at once, took \(times)")
    }
}

// MARK: - Private
private extension SmokeFlowTests {

    /// How long a change may take to show and still count as at once: well below a round trip to the server plus the
    /// accessibility snapshot XCUITest takes after a tap.
    static let instant: TimeInterval = 1.5

    /// Taps `mark` and returns the seconds until its selected state is no longer `from`, checked every 50 ms, or a
    /// day when it has not changed within ten seconds.
    @MainActor
    static func tapUntilChanged(_ mark: XCUIElement, from: Bool) -> TimeInterval {
        let start = Date()
        mark.tap()
        let deadline = start.addingTimeInterval(10)
        while Date() < deadline {
            if mark.isSelected != from { return Date().timeIntervalSince(start) }
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        return 86_400
    }
}
