import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The destination row of an Inbox card opens the choice of the personal tenant, the spaces the person owns and the
    /// open projects of one. A picked project shows on the card, and picking Personal takes it back. The test approves
    /// nothing, so it leaves the card as it found it. It is skipped when the card on top cannot go into a space.
    @MainActor
    func testTheDestinationOfAnInboxCardIsChosenAndTakenBack() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Inbox")
        let inbox = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "inbox"].firstMatch
        app.scrollUntilHittable(inbox)
        inbox.tap()
        let screen = app.descendants(matching: .any)[InboxIdentifiers.screen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The overview must open the Inbox")
        let destination = app.descendants(matching: .any)[InboxIdentifiers.destination].firstMatch
        try XCTSkipUnless(destination.waitForExistence(timeout: 15), "No card on top may go into a space")
        app.scrollUntilHittable(destination)
        let personalValue = destination.value as? String

        destination.tap()
        let sheet = app.descendants(matching: .any)[InboxIdentifiers.destinationSheet].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "The row must open the choice of the destination")
        let personal = app.descendants(matching: .any)[InboxIdentifiers.destinationPersonal].firstMatch
        XCTAssertTrue(personal.exists, "The choice must offer the personal tenant")
        let space = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", InboxIdentifiers.destinationSpacePrefix))
            .firstMatch
        XCTAssertTrue(space.exists, "The choice must list a space the person owns")
        space.tap()
        let project = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", InboxIdentifiers.destinationProjectPrefix))
            .firstMatch
        try XCTSkipUnless(project.waitForExistence(timeout: 15), "The space has no open project")
        project.tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5), "Picking a project must close the choice")
        XCTAssertNotEqual(destination.value as? String, personalValue, "The card must name the space it goes into")

        destination.tap()
        XCTAssertTrue(personal.waitForExistence(timeout: 5), "The row must open the choice again")
        personal.tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5), "Picking Personal must close the choice")
        XCTAssertEqual(destination.value as? String, personalValue, "The card must be personal again")
    }
}
