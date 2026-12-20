import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The overview's row of the space the person is a member of opens that space's overview, and its Recordings row
    /// the space's recordings, with the recorder of its owner. It reads and changes nothing: it starts no recording. It
    /// needs the test server of the runner, so it is skipped without one.
    @MainActor
    func testTheOverviewRowOfASpaceOpensItsRecordings() throws {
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

        let recordingsRow = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "recordings"].firstMatch
        XCTAssertTrue(recordingsRow.waitForExistence(timeout: 10), "The overview of a space must offer its recordings")
        recordingsRow.tap()
        let screen = app.descendants(matching: .any)[RecordingsIdentifiers.recordingsScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 15), "The Recordings row must open the recordings of the space")
        let record = app.descendants(matching: .any)[RecordingsIdentifiers.record].firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 10), "The owner of the space must be offered the recorder")
    }
}
