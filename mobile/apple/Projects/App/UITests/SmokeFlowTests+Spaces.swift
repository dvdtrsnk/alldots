import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The Spaces row of the profile sheet opens the page of the person's spaces, and a space's row, when the person
    /// has one, opens its settings. It reads and changes nothing. It needs a signed-in session, so it is skipped on a
    /// fresh simulator, and a server that answers `/api/spaces`, so it is skipped where the page shows its failure.
    /// On the test server the one space is `UI test space`.
    @MainActor
    func testTheSpacesRowOfTheProfileSheetOpensTheSpacesAndTheSettingsOfOne() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        let row = app.descendants(matching: .any)[AccountIdentifiers.profileRowPrefix + "spaces"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The profile sheet must offer the Spaces row")
        row.tap()

        let screen = app.descendants(matching: .any)[SpacesIdentifiers.spacesScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The Spaces row must open the Spaces page")
        let create = app.descendants(matching: .any)[SpacesIdentifiers.spacesCreate].firstMatch
        try XCTSkipUnless(create.waitForExistence(timeout: 15), "The server has none, so the page shows its failure")

        let spaceRows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", SpacesIdentifiers.spacesRowPrefix))
        try XCTSkipUnless(spaceRows.firstMatch.exists, "The person has no space, so there are no settings to open")
        spaceRows.firstMatch.tap()
        let settings = app.descendants(matching: .any)[SpacesIdentifiers.settingsScreen].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "A space's row must open its settings")
    }

    /// The calendar feed section of a space's settings makes the member's link and shows its address once, with Copy
    /// and Subscribe in Calendar, and revoking it, after the confirmation, shows the section without a link again. It
    /// makes and ends the one link of the test server's member. It needs the test server of the runner, so it is
    /// skipped without one.
    @MainActor
    func testTheCalendarFeedSectionOfASpaceMakesAndRevokesTheMembersLink() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        let row = app.descendants(matching: .any)[AccountIdentifiers.profileRowPrefix + "spaces"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The profile sheet must offer the Spaces row")
        row.tap()
        let spaceRows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", SpacesIdentifiers.spacesRowPrefix))
        XCTAssertTrue(spaceRows.firstMatch.waitForExistence(timeout: 15), "The test server's member has a space")
        spaceRows.firstMatch.tap()

        let create = app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedCreate].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 10), "A member without a link is offered to create one")
        create.tap()
        let address = app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedUrl].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10), "The new link's address is shown")
        XCTAssertTrue(app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedCopy].firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedSubscribe].firstMatch.exists)

        let revoke = app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedRevoke].firstMatch
        for _ in 0..<4 where !revoke.exists || !revoke.isHittable { app.swipeUp() }
        XCTAssertTrue(revoke.waitForExistence(timeout: 10), "A member with a link is offered to revoke it")
        revoke.tap()
        let confirm = app.descendants(matching: .any)[SpacesIdentifiers.settingsConfirmAction].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "Revoking asks first")
        confirm.tap()
        let again = app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedCreate].firstMatch
        for _ in 0..<4 where !again.exists { app.swipeDown() }
        XCTAssertTrue(again.waitForExistence(timeout: 10), "Without a link the section offers to make one again")
        XCTAssertFalse(app.descendants(matching: .any)[SpacesIdentifiers.settingsFeedUrl].firstMatch.exists)
    }

    /// The switch of writing members' changes to the member's calendar, which the settings of a space offer to its
    /// owner, turns on and off and keeps its state, which the test server holds. It needs the test server of the
    /// runner, so it is skipped without one.
    @MainActor
    func testTheOwnerTurnsTheSwitchOfWritingMembersChangesToTheirCalendarOnAndOff() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        let row = app.descendants(matching: .any)[AccountIdentifiers.profileRowPrefix + "spaces"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "The profile sheet must offer the Spaces row")
        row.tap()
        let spaceRows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", SpacesIdentifiers.spacesRowPrefix))
        XCTAssertTrue(spaceRows.firstMatch.waitForExistence(timeout: 15), "The test server's member has a space")
        spaceRows.firstMatch.tap()

        let writeThrough = app.descendants(matching: .any)[SpacesIdentifiers.settingsWriteThrough].firstMatch
        for _ in 0..<4 where !writeThrough.exists || !writeThrough.isHittable { app.swipeUp() }
        XCTAssertTrue(writeThrough.waitForExistence(timeout: 10), "An owner is offered the switch")
        XCTAssertEqual(writeThrough.value as? String, "0", "The switch starts off")
        tap(trailingEdgeOf: writeThrough)
        XCTAssertTrue(
            Self.waitUntil { (writeThrough.value as? String) == "1" },
            "The switch must turn on and keep the value the server answered"
        )
        tap(trailingEdgeOf: writeThrough)
        XCTAssertTrue(Self.waitUntil { (writeThrough.value as? String) == "0" }, "...and turn off again")
    }

    /// The overview's row of the space the person is a member of opens that space's overview, its Tasks row the Today
    /// tab of the space, and the task the test server seeded for today opens its details. It reads and changes
    /// nothing. It needs the test server of the runner, so it is skipped without one.
    @MainActor
    func testTheOverviewRowOfASpaceOpensItsTasksAndTheDetailsOfATask() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "The app must sign in to the test server")
        let spaceRow = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                OverviewIdentifiers.spacePrefix,
                UITestServer.spaceName
            ))
            .firstMatch
        app.scrollUntilHittable(spaceRow)
        XCTAssertTrue(spaceRow.isHittable, "The overview must list the space \(UITestServer.spaceName)")
        spaceRow.tap()

        let tasksRow = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "tasks"].firstMatch
        XCTAssertTrue(tasksRow.waitForExistence(timeout: 10), "The overview of a space must offer its tasks")
        tasksRow.tap()
        let screen = app.descendants(matching: .any)[TasksIdentifiers.screen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 15), "The Tasks row must open the tasks of the space")
        let task = app.staticTexts[UITestServer.taskTitle].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 15), "The seeded task must be on the space's Today tab")
        task.tap()

        let details = app.descendants(matching: .any)[TasksIdentifiers.editorDetails].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 10), "A tapped task must offer its details")
        details.tap()
        let sheet = app.descendants(matching: .any)[TasksIdentifiers.detailsScreen].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "The details button must open the task's details")
    }

    /// The Today tab of the person's own Tasks lists the task of a space the person is assigned to for today under the
    /// space's name. It reads and changes nothing. It needs the test server of the runner, so it is skipped without
    /// one.
    @MainActor
    func testTheTodayTabOfThePersonalTasksListsTheTaskOfASpaceUnderItsName() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "The app must sign in to the test server")
        let tasksRow = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "tasks"].firstMatch
        XCTAssertTrue(tasksRow.waitForExistence(timeout: 10), "The Overview must offer the tasks")
        tasksRow.tap()

        let section = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                TasksIdentifiers.spaceSectionPrefix,
                UITestServer.spaceName
            ))
            .firstMatch
        XCTAssertTrue(
            section.waitForExistence(timeout: 30),
            "Today must have a section named \(UITestServer.spaceName)"
        )
        let task = app.staticTexts[UITestServer.taskTitle].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 10), "The space's task must be on Today")
        XCTAssertLessThan(section.frame.minY, task.frame.minY, "The task must be listed under its space's name")
    }
}

// MARK: - Helpers
private extension SmokeFlowTests {

    /// Taps the switch of a toggle row at its trailing edge: a tap in the middle of the row lands on its label, which
    /// does not switch it.
    @MainActor
    func tap(trailingEdgeOf toggle: XCUIElement) {
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
    }
}

// MARK: - Scrolling
extension XCUIApplication {

    /// Waits for `element` and swipes the screen up until it can be tapped, at most ten times: a row below the screen
    /// is not in the accessibility tree before it is scrolled to, and one the app still loads appears while waiting.
    @MainActor
    func scrollUntilHittable(_ element: XCUIElement) {
        for _ in 0..<10 {
            if element.waitForExistence(timeout: 3), element.isHittable { return }
            swipeUp()
        }
    }
}
