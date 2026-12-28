import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// An Inbox card goes to the personal tenant until the person picks a shared project they own in its project field.
    /// Approving it then shows the notice that offers to open the item there, and Undo brings the card back. It approves
    /// the card the test server of the runner seeded and takes the approval back, so the server ends with the card it
    /// started with. A run that fails between the two leaves the card approved, which reaches no other run: the runner
    /// starts a new server for each. Without that server the flow is skipped.
    @MainActor
    func testAnInboxCardIsApprovedIntoASharedProjectAndTakenBack() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "The app must sign in to the test server")
        let inbox = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "inbox"].firstMatch
        app.scrollUntilHittable(inbox)
        inbox.tap()
        let field = app.descendants(matching: .any)[InboxIdentifiers.fieldPrefix + "project"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15), "The seeded card must have the field of its project")

        pickTheSharedProject(in: app, from: field)
        let notice = app.descendants(matching: .any)[InboxIdentifiers.destinationNotice].firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 5), "The card must say who will see what it creates")
        XCTAssertTrue(notice.label.contains(UITestServer.sharedProjectName), "...and name the shared project")

        app.descendants(matching: .any)[InboxIdentifiers.approve].firstMatch.tap()
        let undo = app.descendants(matching: .any)[InboxIdentifiers.toastUndo].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 15), "The approval must offer to be taken back")
        let show = app.descendants(matching: .any)[InboxIdentifiers.toastShow].firstMatch
        XCTAssertTrue(show.exists, "...and to open the item in the shared project")
        XCTAssertTrue(field.waitForNonExistence(timeout: 5), "The approved card must leave the stack")
        undo.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 15), "Undo must bring the card back")
    }

    // MARK: - Private
    /// Opens the picker of the card's project field and picks the seeded shared project.
    @MainActor
    private func pickTheSharedProject(in app: XCUIApplication, from field: XCUIElement) {
        app.scrollUntilHittable(field)
        field.tap()
        let picker = app.descendants(matching: .any)[InboxIdentifiers.picker].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "The field must open its picker")
        let project = row(InboxIdentifiers.optionPrefix, named: UITestServer.sharedProjectName, in: app)
        XCTAssertTrue(project.waitForExistence(timeout: 15), "The picker must list the shared project")
        project.tap()
        XCTAssertTrue(picker.waitForNonExistence(timeout: 5), "Picking a project must close the picker")
    }

    @MainActor
    private func row(_ prefix: String, named name: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", prefix, name))
            .firstMatch
    }
}
