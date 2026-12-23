import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// An Inbox card goes to the personal tenant until the person picks a space they own and a project of it. Approving
    /// it then shows the notice that offers to open the item there, and Undo brings the card back as a personal one. It
    /// approves the card the test server of the runner seeded and takes the approval back, so the server ends with the
    /// card it started with. A run that fails between the two leaves the card approved, which reaches no other run: the
    /// runner starts a new server for each. Without that server the flow is skipped.
    @MainActor
    func testAnInboxCardIsApprovedIntoAProjectOfASpaceAndTakenBack() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "The app must sign in to the test server")
        let inbox = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "inbox"].firstMatch
        app.scrollUntilHittable(inbox)
        inbox.tap()
        let destination = app.descendants(matching: .any)[InboxIdentifiers.destination].firstMatch
        XCTAssertTrue(destination.waitForExistence(timeout: 15), "The seeded card must offer where it goes")
        let personalValue = try XCTUnwrap(destination.value as? String)
        XCTAssertFalse(personalValue.contains(UITestServer.spaceName), "A card must start as a personal one")

        pickTheProjectOfTheSpace(in: app, from: destination)
        let sharedValue = try XCTUnwrap(destination.value as? String)
        XCTAssertTrue(sharedValue.contains(UITestServer.spaceName), "The card must name the space it goes into")
        XCTAssertTrue(sharedValue.contains(UITestServer.projectName), "...and the project")

        app.descendants(matching: .any)[InboxIdentifiers.approve].firstMatch.tap()
        let undo = app.descendants(matching: .any)[InboxIdentifiers.toastUndo].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "The approval must offer to be taken back")
        let show = app.descendants(matching: .any)[InboxIdentifiers.toastShow].firstMatch
        XCTAssertTrue(show.exists, "...and to open the item in the space")
        XCTAssertTrue(destination.waitForNonExistence(timeout: 5), "The approved card must leave the stack")
        undo.tap()
        XCTAssertTrue(destination.waitForExistence(timeout: 15), "Undo must bring the card back")
        XCTAssertEqual(destination.value as? String, personalValue, "...as a personal one")
    }

    // MARK: - Private
    /// Opens the choice of the destination, checks that it starts at Personal and picks the seeded project.
    @MainActor
    private func pickTheProjectOfTheSpace(in app: XCUIApplication, from destination: XCUIElement) {
        app.scrollUntilHittable(destination)
        destination.tap()
        let personal = app.descendants(matching: .any)[InboxIdentifiers.destinationPersonal].firstMatch
        XCTAssertTrue(personal.waitForExistence(timeout: 5), "The row must open the choice of the destination")
        XCTAssertTrue(personal.isSelected, "The choice must start at the personal tenant")
        row(InboxIdentifiers.destinationSpacePrefix, named: UITestServer.spaceName, in: app).tap()
        let project = row(InboxIdentifiers.destinationProjectPrefix, named: UITestServer.projectName, in: app)
        XCTAssertTrue(project.waitForExistence(timeout: 15), "The choice must list the project of the space")
        project.tap()
        XCTAssertTrue(personal.waitForNonExistence(timeout: 5), "Picking a project must close the choice")
    }

    @MainActor
    private func row(_ prefix: String, named name: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", prefix, name))
            .firstMatch
    }
}
