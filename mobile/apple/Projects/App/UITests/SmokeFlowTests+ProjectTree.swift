import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// A project is put under another by drag and drop, inside the sections of the list, and back to the top level by
    /// dropping it on the "Top level" zone. It needs a signed-in session whose projects are all at the top level, so
    /// that moving one back leaves the tree as it was, and are at least two that show in one section each; it is
    /// skipped without them.
    @MainActor
    func testAProjectIsPutUnderAnotherByDragAndDropAndBackToTheTopLevel() throws {
        let app = try Self.openAllProjects()
        let (source, parent) = try Self.leafProjects(in: app)

        Self.drag(Self.element(source, in: app), onto: Self.element(parent, in: app))
        let toggle = Self.element(Self.toggle(of: parent), in: app)
        XCTAssertTrue(toggle.waitForExistence(timeout: 15), "The project must lie under the one it was dropped on")

        Self.reveal(source, under: parent, in: app)
        let zone = Self.element(CollectionsIdentifiers.treeTopLevel, in: app)
        XCTAssertTrue(zone.waitForExistence(timeout: 10), "The top level must offer a zone once a project lies under")
        Self.drag(Self.element(source, in: app), onto: zone)
        XCTAssertTrue(
            Self.waitUntil { !toggle.exists },
            "The project must leave its parent for the top level it was dropped on"
        )
    }

    /// A project is put under another through "Move under..." of its menu, and back to the top level through the
    /// menu's "Top level", with no drag. It needs the same session and projects as the drag, so it is skipped without
    /// them.
    @MainActor
    func testAProjectIsPutUnderAnotherThroughMoveUnderAndBackToTheTopLevel() throws {
        let app = try Self.openAllProjects()
        let (source, parent) = try Self.leafProjects(in: app)

        Self.element(source, in: app).press(forDuration: 1)
        let moveUnder = Self.element(CollectionsIdentifiers.treeMoveUnderPrefix + Self.id(of: source), in: app)
        XCTAssertTrue(moveUnder.waitForExistence(timeout: 5), "A project's menu must offer \"Move under...\"")
        moveUnder.tap()
        let sheet = Self.element(CollectionsIdentifiers.movePickerSheet, in: app)
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "\"Move under...\" must open the picker")
        let candidate = Self.element(CollectionsIdentifiers.movePickerCandidatePrefix + Self.id(of: parent), in: app)
        XCTAssertTrue(candidate.waitForExistence(timeout: 10), "The picker must offer the other project")
        let itself = Self.element(CollectionsIdentifiers.movePickerCandidatePrefix + Self.id(of: source), in: app)
        XCTAssertFalse(itself.exists, "A project must not be offered to itself")
        candidate.tap()
        XCTAssertTrue(Self.waitUntil { !sheet.exists }, "Choosing a project must close the picker")
        let toggle = Self.element(Self.toggle(of: parent), in: app)
        XCTAssertTrue(toggle.waitForExistence(timeout: 15), "The project must lie under the one it was moved under")

        Self.reveal(source, under: parent, in: app)
        Self.element(source, in: app).press(forDuration: 1)
        let topLevel = Self.element(CollectionsIdentifiers.treeTopLevelActionPrefix + Self.id(of: source), in: app)
        XCTAssertTrue(topLevel.waitForExistence(timeout: 5), "A project under another must offer \"Top level\"")
        topLevel.tap()
        XCTAssertTrue(Self.waitUntil { !toggle.exists }, "The project must leave its parent for the top level")
    }

    /// The list keeps its tag sections with the projects nested inside them, and a project that lies under another
    /// leaves it for another section by being dropped on that section's heading, the same drop that moves a project
    /// with no parent, and back. The section to drop on is neither the project's own nor its parent's: a project is
    /// drawn in the section of its parent, and a drop there only takes it out of the parent. It needs the same session
    /// and projects as the drag, and three sections, one of them holding the project and another project (a section
    /// without projects does not show, so there would be none to drop back on), so it is skipped without them.
    @MainActor
    func testANestedProjectDroppedOnASectionLeavesItsParentAndMovesToThatSection() throws {
        let app = try Self.openAllProjects()
        let headings = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.sectionPrefix))
        XCTAssertTrue(headings.firstMatch.waitForExistence(timeout: 15), "Projects must keep their tag sections")
        try XCTSkipUnless(headings.count >= 3, "Projects have fewer than three sections")
        let (source, parent) = try Self.leafProjects(in: app)
        let origin = try XCTUnwrap(
            Self.section(of: Self.element(source, in: app), among: headings),
            "The project must sit in a section"
        )
        let rows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.rowPrefix))
        try XCTSkipUnless(
            rows.allElementsBoundByIndex.filter { Self.section(of: $0, among: headings) == origin }.count >= 2,
            "The section of the project holds no other project, so it would vanish when the project leaves it"
        )
        let parentSection = try XCTUnwrap(
            Self.section(of: Self.element(parent, in: app), among: headings),
            "The parent must sit in a section"
        )
        let target = try XCTUnwrap(
            headings.allElementsBoundByIndex
                .first { $0.identifier != origin && $0.identifier != parentSection && $0.isHittable }?.identifier,
            "A section other than the project's and its parent's must show"
        )
        try Self.moveUnder(source, parent: parent, in: app)
        let toggle = Self.element(Self.toggle(of: parent), in: app)
        XCTAssertTrue(
            Self.waitUntil {
                app.descendants(matching: .any).matching(identifier: source).allElementsBoundByIndex
                    .contains { Self.section(of: $0, among: headings) == parentSection }
            },
            "The project must be drawn under its parent, in the section of its parent"
        )

        Self.drag(Self.element(source, in: app), onto: Self.element(target, in: app))
        XCTAssertTrue(Self.waitUntil { !toggle.exists }, "The project must leave its parent")
        XCTAssertTrue(
            Self.waitUntil { Self.section(of: Self.element(source, in: app), among: headings) == target },
            "The project must move into the section it was dropped on"
        )
        let back = Self.element(origin, in: app)
        XCTAssertTrue(back.waitForExistence(timeout: 5), "The section the project came from must still show")
        Self.drag(Self.element(source, in: app), onto: back)
        XCTAssertTrue(
            Self.waitUntil { Self.section(of: Self.element(source, in: app), among: headings) == origin },
            "The project must move back into the section it came from"
        )
    }

    /// A project that lies under another is listed in the Subprojects section of its parent, opens from there, names
    /// its parent in its header and opens the parent from there, and the "Only this project" switch turns on and off.
    /// It puts a project of the session under another through "Move under..." and back to the top level, so it needs
    /// the same session and projects as the drag, and is skipped without them.
    @MainActor
    func testASubprojectIsListedUnderItsParentAndOpensItsParentBack() throws {
        let app = try Self.openAllProjects()
        let (child, parent) = try Self.leafProjects(in: app)
        try Self.moveUnder(child, parent: parent, in: app)

        Self.element(parent, in: app).tap()
        Self.openRelated(in: app)
        let subproject = Self.element(CollectionsIdentifiers.subprojectPrefix + Self.id(of: child), in: app)
        XCTAssertTrue(subproject.waitForExistence(timeout: 15), "The parent must list the project under it")
        XCTAssertTrue(Self.element(CollectionsIdentifiers.projectSubprojects, in: app).exists)
        let onlyThis = Self.element(CollectionsIdentifiers.projectOnlyThis, in: app)
        XCTAssertTrue(onlyThis.exists, "A project with subprojects must offer \"Only this project\"")
        Self.scrollAboveTabBar(onlyThis, in: app)
        let before = onlyThis.value as? String
        Self.tapSwitch(onlyThis)
        XCTAssertTrue(
            Self.waitUntil { (onlyThis.value as? String) != before },
            "\"Only this project\" must switch when tapped"
        )
        Self.tapSwitch(onlyThis)
        XCTAssertTrue(Self.waitUntil { (onlyThis.value as? String) == before }, "...and switch back")

        subproject.tap()
        let parentLine = Self.element(CollectionsIdentifiers.projectParent, in: app)
        XCTAssertTrue(parentLine.waitForExistence(timeout: 15), "A subproject must name its parent in its header")
        parentLine.tap()
        XCTAssertTrue(Self.waitUntil { !parentLine.exists }, "Tapping the parent must leave the subproject")
        Self.openRelated(in: app)
        XCTAssertTrue(
            Self.element(CollectionsIdentifiers.subprojectPrefix + Self.id(of: child), in: app)
                .waitForExistence(timeout: 15),
            "Tapping the parent must open it, with the subproject listed again"
        )

        Self.goBack(in: app, until: CollectionsIdentifiers.collectionScreen)
        try Self.moveToTopLevel(child, under: parent, in: app)
    }

    /// Setting a project to done while a project below it is active offers to close that too, and each answer does what
    /// it says: "Just this project" leaves the subproject as it was, and "Close subprojects too" closes it. It puts a
    /// project of the session under another through "Move under...", sets both to in progress for the flow, and puts
    /// their statuses and the tree back through the app, so it needs the same session and projects as the drag and is
    /// skipped without them.
    @MainActor
    func testClosingAParentOffersToCloseItsSubprojectsToo() throws {
        let app = try Self.openAllProjects()
        let (child, parent) = try Self.leafProjects(in: app)
        try Self.moveUnder(child, parent: parent, in: app)

        // The page of the parent is opened again once the subproject is active, so that it loads that status.
        Self.element(parent, in: app).tap()
        let childStatus = try Self.setSubprojectStatus("inProgress", of: child, in: app)
        Self.goBack(in: app, until: CollectionsIdentifiers.collectionScreen)
        let parentRow = Self.element(parent, in: app)
        XCTAssertTrue(parentRow.waitForExistence(timeout: 10), "The list must show the parent again")
        parentRow.tap()
        Self.openRelated(in: app)
        let subproject = Self.element(CollectionsIdentifiers.subprojectPrefix + Self.id(of: child), in: app)
        XCTAssertTrue(subproject.waitForExistence(timeout: 15), "The parent must list the project under it")
        let parentStatus = try Self.setStatus("inProgress", in: app)
        let active = subproject.label

        Self.setDone(closeSubprojects: false, in: app)
        XCTAssertEqual(subproject.label, active, "\"Just this project\" must leave the subproject as it is")
        XCTAssertEqual(
            try Self.setSubprojectStatus("inProgress", of: child, in: app),
            "inProgress",
            "\"Just this project\" must leave the subproject active"
        )

        _ = try Self.setStatus("inProgress", in: app)
        Self.setDone(closeSubprojects: true, in: app)
        XCTAssertTrue(
            Self.waitUntil { subproject.label != active },
            "\"Close subprojects too\" must close the subproject"
        )

        // The parent goes first: while the subproject is closed, putting the parent back to done or archived offers
        // nothing.
        _ = try Self.setStatus(parentStatus, in: app)
        XCTAssertEqual(
            try Self.setSubprojectStatus(childStatus, of: child, in: app),
            "done",
            "\"Close subprojects too\" must set the subproject to the status of its parent"
        )
        Self.goBack(in: app, until: CollectionsIdentifiers.collectionScreen)
        try Self.moveToTopLevel(child, under: parent, in: app)
    }

    // MARK: - Helpers
    /// Puts the project `source` under `parent` through "Move under...", and waits for the parent's chevron.
    @MainActor
    private static func moveUnder(_ source: String, parent: String, in app: XCUIApplication) throws {
        element(source, in: app).press(forDuration: 1)
        let moveUnder = element(CollectionsIdentifiers.treeMoveUnderPrefix + id(of: source), in: app)
        XCTAssertTrue(moveUnder.waitForExistence(timeout: 5), "A project's menu must offer \"Move under...\"")
        moveUnder.tap()
        let candidate = element(CollectionsIdentifiers.movePickerCandidatePrefix + id(of: parent), in: app)
        XCTAssertTrue(candidate.waitForExistence(timeout: 10), "The picker must offer the other project")
        candidate.tap()
        XCTAssertTrue(element(toggle(of: parent), in: app).waitForExistence(timeout: 15), "The project must lie under")
    }

    /// Puts the project `source`, which lies under `parent`, back at the top level.
    @MainActor
    private static func moveToTopLevel(_ source: String, under parent: String, in app: XCUIApplication) throws {
        reveal(source, under: parent, in: app)
        element(source, in: app).press(forDuration: 1)
        let topLevel = element(CollectionsIdentifiers.treeTopLevelActionPrefix + id(of: source), in: app)
        XCTAssertTrue(topLevel.waitForExistence(timeout: 5), "A project under another must offer \"Top level\"")
        topLevel.tap()
        XCTAssertTrue(waitUntil { !element(toggle(of: parent), in: app).exists }, "The project must leave its parent")
    }

    /// Opens the section of the open project that holds its subprojects, which a project's page shows closed.
    @MainActor
    private static func openRelated(in app: XCUIApplication) {
        let related = element(CollectionsIdentifiers.projectRelated, in: app)
        XCTAssertTrue(related.waitForExistence(timeout: 15), "The parent must show the section of what belongs to it")
        guard !element(CollectionsIdentifiers.projectSubprojects, in: app).exists else { return }
        scrollAboveTabBar(related, in: app)
        related.tap()
    }

    /// Sets the open project to done and answers the offer to close its subprojects too: with "Close subprojects too"
    /// when `closeSubprojects` is true, otherwise with "Just this project".
    @MainActor
    private static func setDone(closeSubprojects: Bool, in app: XCUIApplication) {
        openSettings(in: app)
        let done = element(CollectionsIdentifiers.projectStatusPrefix + "done", in: app)
        done.tap()
        let confirm = element(CollectionsIdentifiers.closeOfferConfirm, in: app)
        let dismiss = element(CollectionsIdentifiers.closeOfferDismiss, in: app)
        XCTAssertTrue(dismiss.waitForExistence(timeout: 15), "Done with an active subproject must offer to close it")
        XCTAssertTrue(confirm.exists, "The offer must offer to close the subprojects too")
        (closeSubprojects ? confirm : dismiss).tap()
        XCTAssertTrue(waitUntil { !confirm.exists && !dismiss.exists }, "The offer must go once it is answered")
        XCTAssertTrue(waitUntil { done.isSelected }, "The project must be done whichever way the offer is answered")
        closeSettings(in: app)
    }

    /// Sets the subproject `child` of the open project to `status` in its own settings, comes back to the open
    /// project, and returns the status the subproject had.
    @MainActor
    private static func setSubprojectStatus(
        _ status: String,
        of child: String,
        in app: XCUIApplication
    ) throws -> String {
        openRelated(in: app)
        let subproject = element(CollectionsIdentifiers.subprojectPrefix + id(of: child), in: app)
        XCTAssertTrue(subproject.waitForExistence(timeout: 15), "The open project must list the project under it")
        scrollAboveTabBar(subproject, in: app)
        subproject.tap()
        let before = try setStatus(status, in: app)
        goBack(in: app, until: CollectionsIdentifiers.projectSubprojects)
        return before
    }

    /// Sets the open project to `status` in its settings, which close again, and returns the status it had.
    @MainActor
    private static func setStatus(_ status: String, in app: XCUIApplication) throws -> String {
        openSettings(in: app)
        let options = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.projectStatusPrefix))
        let chosen = try XCTUnwrap(options.allElementsBoundByIndex.first { $0.isSelected }, "A project has a status")
        let before = String(chosen.identifier.dropFirst(CollectionsIdentifiers.projectStatusPrefix.count))
        if before != status {
            let option = element(CollectionsIdentifiers.projectStatusPrefix + status, in: app)
            option.tap()
            XCTAssertTrue(waitUntil { option.isSelected }, "The status must show as chosen once it is written")
        }
        closeSettings(in: app)
        return before
    }

    /// Opens the settings of the open project, and waits for the statuses they offer.
    @MainActor
    private static func openSettings(in app: XCUIApplication) {
        let settings = element(CollectionsIdentifiers.projectSettings, in: app)
        XCTAssertTrue(settings.waitForExistence(timeout: 15), "A project must offer its settings")
        settings.tap()
        let done = element(CollectionsIdentifiers.projectStatusPrefix + "done", in: app)
        XCTAssertTrue(done.waitForExistence(timeout: 10), "The settings must offer the statuses")
    }

    @MainActor
    private static func closeSettings(in app: XCUIApplication) {
        let done = element(CollectionsIdentifiers.projectSettingsDone, in: app)
        XCTAssertTrue(done.waitForExistence(timeout: 10), "The settings must offer to close")
        done.tap()
        XCTAssertTrue(waitUntil { !done.exists }, "The settings must close")
    }

    /// Scrolls the page up until `element` lies above the floating tab bar, at most five times: the element counts as
    /// hittable behind the bar, but a tap there lands on the bar's own buttons.
    @MainActor
    private static func scrollAboveTabBar(_ element: XCUIElement, in app: XCUIApplication) {
        let limit = app.windows.firstMatch.frame.height * 0.8
        for _ in 0..<5 where !(element.isHittable && element.frame.maxY < limit) {
            app.swipeUp()
        }
    }

    /// Taps the switch of a toggle row at its trailing edge: a tap in the middle of the row lands on its label, which
    /// does not switch it.
    @MainActor
    private static func tapSwitch(_ toggle: XCUIElement) {
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
    }

    /// Goes back through the navigation bar until the element `identifier` shows, at most five times.
    @MainActor
    private static func goBack(in app: XCUIApplication, until identifier: String) {
        for _ in 0..<5 where !element(identifier, in: app).exists {
            app.navigationBars.buttons.element(boundBy: 0).tap()
            _ = element(identifier, in: app).waitForExistence(timeout: 2)
        }
    }

    /// The app on the all-projects page.
    @MainActor
    private static func openAllProjects() throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = element(OverviewIdentifiers.profile, in: app)
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Projects")
        let allProjects = element(OverviewIdentifiers.rowPrefix + "allProjects", in: app)
        XCTAssertTrue(allProjects.waitForExistence(timeout: 10), "The Overview must offer all projects")
        allProjects.tap()
        return app
    }

    /// The identifiers of two projects of the list that have no project below them and show once, in one section: the
    /// one to move and the one to move it under.
    @MainActor
    private static func leafProjects(in app: XCUIApplication) throws -> (source: String, parent: String) {
        let rows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", CollectionsIdentifiers.rowPrefix))
        try XCTSkipUnless(rows.firstMatch.waitForExistence(timeout: 15), "Projects hold no project")
        try XCTSkipIf(element(CollectionsIdentifiers.treeTopLevel, in: app).exists, "A project lies under another")
        let leaves = rows.allElementsBoundByIndex
            .filter { $0.isHittable }
            .map(\.identifier)
            .filter { !element(toggle(of: $0), in: app).exists }
            .filter { app.descendants(matching: .any).matching(identifier: $0).count == 1 }
        try XCTSkipUnless(leaves.count >= 2, "Projects hold fewer than two projects without projects below them")
        return (source: leaves[1], parent: leaves[0])
    }

    /// The identifier of the chevron of the project whose row is `row`.
    private static func toggle(of row: String) -> String {
        CollectionsIdentifiers.treeTogglePrefix + id(of: row)
    }

    /// The project id of a row identifier.
    private static func id(of row: String) -> String {
        String(row.dropFirst(CollectionsIdentifiers.rowPrefix.count))
    }

    @MainActor
    private static func element(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    /// Makes the row `row` show, opening the projects under the row `parent` when it does not yet.
    @MainActor
    private static func reveal(_ row: String, under parent: String, in app: XCUIApplication) {
        guard !element(row, in: app).waitForExistence(timeout: 2) else { return }
        element(toggle(of: parent), in: app).tap()
        _ = element(row, in: app).waitForExistence(timeout: 5)
    }
}
