import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The page of a project of a space the person owns opens the personal mail narrowed to the threads linked to it,
    /// and removing the chip that names the project widens the list again. It reads and changes nothing. It needs the
    /// test server of the runner, so it is skipped without one.
    @MainActor
    func testTheLinkedMailOfAProjectOfASpaceOpensTheMailNarrowedToIt() throws {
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

        let allProjects = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "allProjects"].firstMatch
        XCTAssertTrue(allProjects.waitForExistence(timeout: 10), "The overview of a space must offer its projects")
        allProjects.tap()
        let project = app.descendants(matching: .any)
            .matching(NSPredicate(
                format: "identifier BEGINSWITH %@ AND label CONTAINS %@",
                CollectionsIdentifiers.rowPrefix,
                UITestServer.projectName
            ))
            .firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 15), "The space must list its seeded project")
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
}
