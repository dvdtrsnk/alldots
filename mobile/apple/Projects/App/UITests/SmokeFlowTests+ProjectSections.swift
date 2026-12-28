import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A project moves to another section of Projects by drag and drop, and back to the section it came from. It needs
    /// a signed-in session with projects in at least two sections, so it is skipped without them.
    @MainActor
    func testAProjectMovesBetweenTheSectionsOfProjectsByDragAndDrop() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Projects")
        let allProjects = app.descendants(matching: .any)[OverviewIdentifiers.rowPrefix + "allProjects"].firstMatch
        XCTAssertTrue(allProjects.waitForExistence(timeout: 10), "The Overview must offer all projects")
        allProjects.tap()

        let headings = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.sectionPrefix))
        let firstRow = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.rowPrefix))
            .firstMatch
        try XCTSkipUnless(firstRow.waitForExistence(timeout: 15), "Projects hold no project")
        XCTAssertTrue(headings.firstMatch.waitForExistence(timeout: 15), "Projects must be sectioned by their tags")
        try XCTSkipUnless(headings.count >= 2, "Projects have a single section")
        let row = app.descendants(matching: .any)[firstRow.identifier].firstMatch
        let origin = try XCTUnwrap(Self.section(of: row, among: headings), "The project must sit in a section")
        let target = try XCTUnwrap(
            headings.allElementsBoundByIndex.first { $0.identifier != origin && $0.isHittable }?.identifier,
            "Another section must show"
        )

        Self.drag(row, onto: app.descendants(matching: .any)[target].firstMatch)
        XCTAssertTrue(
            Self.waitUntil { Self.section(of: row, among: headings) == target },
            "The project must move into the section it was dropped on"
        )

        let back = app.descendants(matching: .any)[origin].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5), "The section the project came from must still show")
        Self.drag(row, onto: back)
        XCTAssertTrue(
            Self.waitUntil { Self.section(of: row, among: headings) == origin },
            "The project must move back into the section it came from"
        )
    }

    // MARK: - Helpers
    /// Lifts `element` with a long press and drops it on `target`, holding over it so the drop lands there. A project
    /// row has a context menu too, which a hold of a second or more opens instead of lifting the row.
    @MainActor
    static func drag(_ element: XCUIElement, onto target: XCUIElement) {
        element.press(forDuration: 0.6, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 1)
    }

    /// The identifier of the section heading right above `row`; nil when no heading is above it.
    @MainActor
    static func section(of row: XCUIElement, among headings: XCUIElementQuery) -> String? {
        guard row.exists else { return nil }
        let top = row.frame.minY
        return headings.allElementsBoundByIndex
            .filter { $0.frame.maxY <= top }
            .max { $0.frame.minY < $1.frame.minY }?
            .identifier
    }

    /// Whether `condition` holds within fifteen seconds, checked every half second.
    @MainActor
    static func waitUntil(_ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        return condition()
    }
}
