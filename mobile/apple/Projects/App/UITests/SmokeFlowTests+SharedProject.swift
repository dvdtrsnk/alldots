import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The page of a project of a space the person owns, opened from the list of all projects, opens the personal mail
    /// narrowed to the threads linked to it, and removing the chip that names the project widens the list again. It
    /// reads and changes nothing. It needs the test server of the runner, so it is skipped without one.
    @MainActor
    func testTheLinkedMailOfAProjectOfASpaceOpensTheMailNarrowedToIt() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        openAllProjects(of: app)
        let project = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                CollectionsIdentifiers.rowPrefix,
                UITestServer.projectName
            ))
            .firstMatch
        app.scrollUntilHittable(project)
        XCTAssertTrue(project.isHittable, "All projects must list the project of the space")
        project.tap()

        let linkedMail = app.descendants(matching: .any)[CollectionsIdentifiers.projectLinkedMail].firstMatch
        XCTAssertTrue(linkedMail.waitForExistence(timeout: 15), "The owner of the space must be offered linked mail")
        linkedMail.tap()
        let chip = app.descendants(matching: .any)[MailIdentifiers.threadsSpaceProject].firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 15), "The mail must name the project it is narrowed to")
        let name = chip.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", UITestServer.projectName))
        XCTAssertTrue(name.firstMatch.waitForExistence(timeout: 10), "...by its name")
        chip.buttons.firstMatch.tap()
        XCTAssertTrue(chip.waitForNonExistence(timeout: 10), "Removing the chip must widen the mail again")
    }

    /// The first line of the page of a shared project opens the sheet of its sharing. It reads and changes nothing. It
    /// is skipped where the server has no shared project, as the runner's own server has none.
    @MainActor
    func testTheSharedLineOfAProjectOpensItsSharing() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        openAllProjects(of: app)
        let rows = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label CONTAINS[c] %@",
            CollectionsIdentifiers.rowPrefix,
            "shared project"
        ))
        try XCTSkipUnless(rows.firstMatch.waitForExistence(timeout: 15), "The server has no shared project")
        rows.firstMatch.tap()

        let line = app.descendants(matching: .any)[CollectionsIdentifiers.projectSharedLine].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 15), "A shared project's page must say it is shared")
        line.tap()
        // The identifier of the sharing sheet, whose declaration this target does not compile.
        let sharing = app.descendants(matching: .any)["sharing.screen"].firstMatch
        XCTAssertTrue(sharing.waitForExistence(timeout: 10), "The line must open the sharing sheet")
    }
}

// MARK: - Personal links
extension SmokeFlowTests {

    /// "Only for you" on a shared project's page opens a group, and an item of it opens. It reads and changes nothing.
    /// It is skipped where the server has no shared project with a personal link, as the runner's own server has none.
    @MainActor
    func testAPersonalLinkOfASharedProjectOpens() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        openAllProjects(of: app)
        let rows = app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND label CONTAINS[c] %@",
            CollectionsIdentifiers.rowPrefix,
            "shared project"
        ))
        try XCTSkipUnless(rows.firstMatch.waitForExistence(timeout: 15), "The server has no shared project")
        rows.firstMatch.tap()

        let section = app.descendants(matching: .any)[CollectionsIdentifiers.projectPersonalLinks].firstMatch
        app.scrollUntilHittable(section)
        try XCTSkipUnless(section.exists, "The shared project has no personal link")
        let group = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.personalLinkGroupPrefix))
            .firstMatch
        app.scrollUntilHittable(group)
        group.tap()
        let link = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.personalLinkPrefix))
            .firstMatch
        app.scrollUntilHittable(link)
        link.tap()
        XCTAssertTrue(section.waitForNonExistence(timeout: 10), "The linked item must open over the project")
    }
}

// MARK: - Helpers
private extension SmokeFlowTests {

    @MainActor
    func openAllProjects(of app: XCUIApplication) {
        let allProjects = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "allProjects"].firstMatch
        XCTAssertTrue(allProjects.waitForExistence(timeout: 30), "The overview must offer all projects")
        allProjects.tap()
    }
}
