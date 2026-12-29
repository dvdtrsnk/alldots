import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The overview lists the shared project among the projects, its page says it is shared, and its sheet of people
    /// names the invitation that waits. It reads and changes nothing. It needs the test server of the runner, so it is
    /// skipped without one.
    @MainActor
    func testTheSharedProjectOfTheOverviewNamesTheWaitingInvitation() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        openTheSheetOfPeople(of: app)

        let invitation = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", SharingIdentifiers.invitationPrefix))
            .firstMatch
        app.scrollUntilHittable(invitation)
        XCTAssertTrue(invitation.exists, "The sheet must name the waiting invitation")
    }

    /// The calendar feed section of the sheet of people makes the person's link and shows its address with Copy and
    /// Subscribe in Calendar, and revoking it, after the confirmation, offers to make one again. It makes and ends the
    /// one link of the test server's owner. It needs the test server of the runner, so it is skipped without one.
    @MainActor
    func testTheFeedLinkOfTheSharedProjectIsMadeAndRevoked() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        openTheSheetOfPeople(of: app)

        let create = app.descendants(matching: .any)[SharingIdentifiers.feedCreate].firstMatch
        app.scrollUntilHittable(create)
        XCTAssertTrue(create.exists, "A person without a link is offered to create one")
        create.tap()
        let address = app.descendants(matching: .any)[SharingIdentifiers.feedUrl].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10), "The new link's address is shown")
        XCTAssertTrue(app.descendants(matching: .any)[SharingIdentifiers.feedCopy].firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)[SharingIdentifiers.feedSubscribe].firstMatch.exists)

        let revoke = app.descendants(matching: .any)[SharingIdentifiers.feedRevoke].firstMatch
        app.scrollUntilHittable(revoke)
        XCTAssertTrue(revoke.exists, "A person with a link is offered to revoke it")
        revoke.tap()
        let confirm = app.descendants(matching: .any)[SharingIdentifiers.confirmationAction].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "Revoking asks first")
        confirm.tap()
        XCTAssertTrue(create.waitForExistence(timeout: 10), "Without a link the section offers to make one again")
        XCTAssertFalse(address.exists)
    }
}

// MARK: - Helpers
private extension SmokeFlowTests {

    /// Opens the shared project from the overview and its sheet of people from the line that says it is shared.
    @MainActor
    func openTheSheetOfPeople(of app: XCUIApplication) {
        let project = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                OverviewIdentifiers.projectPrefix,
                UITestServer.sharedProjectName
            ))
            .firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 30), "The overview must list the shared project")
        app.scrollUntilHittable(project)
        project.tap()
        let line = app.descendants(matching: .any)[CollectionsIdentifiers.projectSharedLine].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 15), "A shared project's page must say it is shared")
        line.tap()
        let sharing = app.descendants(matching: .any)[SharingIdentifiers.screen].firstMatch
        XCTAssertTrue(sharing.waitForExistence(timeout: 10), "The line must open the sheet of people")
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
