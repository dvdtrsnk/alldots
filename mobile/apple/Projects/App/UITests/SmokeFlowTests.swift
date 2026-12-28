import XCTest

/// The app end to end on an iOS simulator, on the real shared SDK and the app's navigation, as the user drives it.
/// Elements are found by the accessibility identifiers of the app and the features, each equal to the Android test
/// tag of the same element. The app starts on the sign-in form, because no server is signed in on a fresh simulator.
final class SmokeFlowTests: XCTestCase {

    // MARK: - Lifecycle
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    // MARK: - Tests
    @MainActor
    func testAFreshLaunchShowsTheSessionGate() {
        let app = XCUIApplication()
        app.launchSignedOut()
        let gate = app.descendants(matching: .any)[AppIdentifiers.sessionGate].firstMatch
        XCTAssertTrue(gate.waitForExistence(timeout: 15), "The app must start behind the session gate")
    }

    /// Opens the wake settings from the sleep sheet of the Calendar. It needs a signed-in session, which a fresh
    /// simulator does not have, so it is skipped there and runs on a simulator that is signed in to a server. The
    /// system's tab buttons expose no identifier to XCUITest, so the Calendar is the tab bar's second button, and the
    /// sleep calendar's button is told from the other calendars' by its label, as its identifier holds a server id.
    @MainActor
    func testTheWakeSettingsOpenFromTheSleepSheet() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no sleep sheet")
        let calendarTab = app.tabBars.firstMatch.buttons.element(boundBy: 1)
        XCTAssertTrue(calendarTab.waitForExistence(timeout: 10), "The tab bar must offer the Calendar")
        calendarTab.tap()
        let calendars = app.descendants(matching: .any)["calendar.calendars"].firstMatch
        XCTAssertTrue(calendars.waitForExistence(timeout: 10), "The Calendar must offer its calendars")
        calendars.tap()
        let anyInfo = NSPredicate(format: "identifier BEGINSWITH %@", "calendars.info.")
        let infos = app.descendants(matching: .any).matching(anyInfo)
        XCTAssertTrue(infos.firstMatch.waitForExistence(timeout: 10), "The calendars must offer their details")
        let sleepLabels = ["Set up sleep and alarm", "Nastavit spánek a budík"]
        let sleepInfo = infos.matching(NSPredicate(format: "label IN %@", sleepLabels)).firstMatch
        Self.scrollToFind(sleepInfo, in: app)
        XCTAssertTrue(sleepInfo.exists, "The sleep calendar must offer its sheet")
        sleepInfo.tap()

        let wakeSettings = app.descendants(matching: .any)[SleepIdentifiers.wakeSettings].firstMatch
        XCTAssertTrue(
            app.descendants(matching: .any)[SleepIdentifiers.screen].firstMatch.waitForExistence(timeout: 10),
            "The sleep sheet must open"
        )
        Self.scrollToFind(wakeSettings, in: app)
        XCTAssertTrue(wakeSettings.exists, "The sleep sheet must offer the wake settings")
        wakeSettings.tap()

        let screen = app.descendants(matching: .any)[SleepIdentifiers.wakeScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The wake settings must open")
        XCTAssertTrue(app.descendants(matching: .any)[SleepIdentifiers.wakeRequiresCode].firstMatch.exists)
    }

    /// Opens the debug alarm tool from the profile sheet. The production build hides the debug menu until the version
    /// label is tapped seven times, so the test taps it when the button is missing. It needs a signed-in session, so
    /// it is skipped on a fresh simulator. The Simulator has no AlarmKit, so the tool shows its permission as unavailable.
    @MainActor
    func testTheDebugAlarmToolOpensFromTheProfileSheet() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no profile button")
        profile.tap()
        openDebugMenu(app)

        let menu = app.descendants(matching: .any)[AppIdentifiers.debugMenu].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "The debug menu must open")
        app.descendants(matching: .any)[AppIdentifiers.debugAlarmsRow].firstMatch.tap()

        let screen = app.descendants(matching: .any)[AppIdentifiers.debugAlarmScreen].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "The alarm tool must open")
        XCTAssertTrue(app.descendants(matching: .any)[AppIdentifiers.debugAlarmPermission].firstMatch.exists)
    }

    /// The profile sheet's debug menu offers the deployments the app signs in to, the choice the sign-in form's hidden
    /// menu offers too: production, development and the preview, exactly one of them chosen. A session signed in to
    /// the test server has that server's deployment, the preview, chosen. It needs the test server of the runner, so
    /// it is skipped without one.
    @MainActor
    func testTheDebugMenuOfTheProfileSheetOffersTheDeployments() throws {
        try XCTSkipUnless(UITestServer.isAvailable, "The runner has no test server to sign in to")
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 30), "The app must sign in to the test server")
        profile.tap()
        openDebugMenu(app)

        let menu = app.descendants(matching: .any)[AppIdentifiers.debugMenu].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "The debug menu must open")
        let production = app.descendants(matching: .any)[AuthIdentifiers.serverEnvironmentProduction].firstMatch
        let development = app.descendants(matching: .any)[AuthIdentifiers.serverEnvironmentDevelopment].firstMatch
        XCTAssertTrue(production.waitForExistence(timeout: 10), "The debug menu must offer production")
        let preview = app.descendants(matching: .any)[AuthIdentifiers.serverEnvironmentPreview].firstMatch
        XCTAssertTrue(development.exists, "The debug menu must offer development")
        XCTAssertTrue(preview.exists, "The debug menu must offer the preview the test server selects")
        XCTAssertTrue(preview.isSelected, "The test server's deployment must be the chosen one")
        XCTAssertFalse(production.isSelected, "Production must not be chosen")
        XCTAssertFalse(development.isSelected, "Development must not be chosen")
    }

    /// Semp's button sits apart from the tabs at the trailing end of the tab bar, with the bubble docked over it: a
    /// tap opens the chat, and the bubble dragged out and let go where nothing can be given to Semp springs back into
    /// the button. The system's tab buttons expose no identifier to XCUITest, so the bubble is found by its own and
    /// placed against the tab bar's frame. It needs a signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testSempsButtonInTheTabBarOpensTheChatAndTheBubbleReturnsToIt() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no tab bar")
        let tabBar = app.tabBars.firstMatch
        XCTAssertTrue(tabBar.waitForExistence(timeout: 10), "The signed-in app must show its tab bar")

        let bubble = app.descendants(matching: .any)[SempIdentifiers.bubble].firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 10), "The bubble must be docked over Semp's button")
        let docked = bubble.frame
        XCTAssertTrue(
            tabBar.frame.contains(CGPoint(x: docked.midX, y: docked.midY)),
            "The docked bubble must sit in the tab bar, not float above the content"
        )
        XCTAssertGreaterThan(docked.midX, tabBar.frame.midX, "Semp's button must be at the trailing end of the tab bar")

        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: middle, withVelocity: .slow, thenHoldForDuration: 0.1)
        let returned = expectation(for: NSPredicate { _, _ in
            Self.distance(bubble.frame, docked) < 4
        }, evaluatedWith: nil)
        wait(for: [returned], timeout: 5)

        bubble.tap()
        let grabber = app.descendants(matching: .any)[AppIdentifiers.sempGrabber].firstMatch
        XCTAssertTrue(grabber.waitForExistence(timeout: 10), "A tap on Semp's button must open the chat")
    }

    /// A day of the Journal opens with its events and its Inbox closed; a tap on a heading opens the section and
    /// another closes it again. The Inbox of today holds the capture field, which shows only while it is open. The
    /// system's tab buttons expose no identifier to XCUITest, so the Journal is the tab bar's third button. It needs a
    /// signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testTheJournalsEventsAndInboxOpenAndCloseFromTheirHeadings() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Journal")
        let journalTab = app.tabBars.firstMatch.buttons.element(boundBy: 2)
        XCTAssertTrue(journalTab.waitForExistence(timeout: 10), "The tab bar must offer the Journal")
        journalTab.tap()

        let events = app.descendants(matching: .any)[JournalIdentifiers.eventsToggle].firstMatch
        XCTAssertTrue(events.waitForExistence(timeout: 10), "A day must show the heading of its events")
        let closed = events.value as? String
        events.tap()
        XCTAssertNotEqual(events.value as? String, closed, "A tap must open the events")
        events.tap()
        XCTAssertEqual(events.value as? String, closed, "Another tap must close the events again")

        let inbox = app.descendants(matching: .any)[JournalIdentifiers.inboxToggle].firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 10), "Today must show the heading of its Inbox")
        let capture = app.descendants(matching: .any)[JournalIdentifiers.captureText].firstMatch
        XCTAssertFalse(capture.exists, "The Inbox must start closed")
        inbox.tap()
        XCTAssertTrue(capture.waitForExistence(timeout: 5), "A tap must open the Inbox with its capture field")
        inbox.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: capture)
        wait(for: [gone], timeout: 5)
    }

    /// Today shows only away from today's own day: a day picked on the axis brings it, and Today then selects today
    /// and hides again. The axis cells are found by their period, `journal.axis.day.<YYYY-MM-DD>`. It needs a
    /// signed-in session, so it is skipped on a fresh simulator.
    @MainActor
    func testTodayShowsOnlyAwayFromTodayInTheJournal() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Journal")
        let journalTab = app.tabBars.firstMatch.buttons.element(boundBy: 2)
        XCTAssertTrue(journalTab.waitForExistence(timeout: 10), "The tab bar must offer the Journal")
        journalTab.tap()

        let today = app.descendants(matching: .any)[JournalIdentifiers.today].firstMatch
        let events = app.descendants(matching: .any)[JournalIdentifiers.eventsToggle].firstMatch
        XCTAssertTrue(events.waitForExistence(timeout: 10), "The Journal must open on a day")
        XCTAssertFalse(today.exists, "Today must be hidden on today's own day")

        let yesterday = app.descendants(matching: .any)[JournalIdentifiers.axisCellPrefix + "day." + Self.day(-1)]
            .firstMatch
        XCTAssertTrue(yesterday.waitForExistence(timeout: 10), "The axis must show yesterday")
        yesterday.tap()
        XCTAssertTrue(today.waitForExistence(timeout: 5), "Today must show on another day")
        today.tap()
        let hidden = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: today)
        wait(for: [hidden], timeout: 5)
    }

    /// A processed Inbox item of today names what its processing made with underlined text; a tap on it opens that
    /// item over the Journal. It needs a signed-in session and a processed item today, so it is skipped without them.
    @MainActor
    func testTheUnderlinedTextOfAProcessedInboxItemOpensWhatItMade() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Journal")
        let journalTab = app.tabBars.firstMatch.buttons.element(boundBy: 2)
        XCTAssertTrue(journalTab.waitForExistence(timeout: 10), "The tab bar must offer the Journal")
        journalTab.tap()

        let inbox = app.descendants(matching: .any)[JournalIdentifiers.inboxToggle].firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 10), "Today must show the heading of its Inbox")
        inbox.tap()
        let target = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", JournalIdentifiers.inboxTargetPrefix))
            .firstMatch
        try XCTSkipUnless(target.waitForExistence(timeout: 5), "Today has no processed Inbox item")
        target.tap()
        let covered = expectation(for: NSPredicate(format: "isHittable == false"), evaluatedWith: inbox)
        wait(for: [covered], timeout: 10)
    }

    /// An Inbox item of today can be edited and deleted from the menu of a long press. The test writes down an item
    /// of its own, changes its text and deletes it, so it leaves the Inbox as it found it. It needs a signed-in
    /// session, so it is skipped on a fresh simulator.
    @MainActor
    func testAnInboxItemOfTodayIsEditedAndDeletedFromItsMenu() throws {
        let app = XCUIApplication()
        app.launchSignedIn()
        let profile = app.descendants(matching: .any)[OverviewIdentifiers.profile].firstMatch
        try XCTSkipUnless(profile.waitForExistence(timeout: 15), "The app is signed out, so it has no Journal")
        let journalTab = app.tabBars.firstMatch.buttons.element(boundBy: 2)
        XCTAssertTrue(journalTab.waitForExistence(timeout: 10), "The tab bar must offer the Journal")
        journalTab.tap()
        let inbox = app.descendants(matching: .any)[JournalIdentifiers.inboxToggle].firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 10), "Today must show the heading of its Inbox")
        inbox.tap()

        let written = "Smoke \(UUID().uuidString.prefix(8))"
        let field = app.descendants(matching: .any)[JournalIdentifiers.captureText].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Today's Inbox must take something to write down")
        field.tap()
        field.typeText(written + "\n")

        // A capture can be changed once the server holds it; until then a long press opens no menu.
        let row = app.staticTexts[written].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The capture must show in today's Inbox")
        let edit = app.descendants(matching: .any)[JournalIdentifiers.inboxEditMenu].firstMatch
        XCTAssertTrue(openMenu(of: row, showing: edit), "A long press must open the item's menu")
        edit.tap()
        // The system alert does not pass the identifier on to its text field, so the field is the alert's own.
        let text = app.alerts.textFields.firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 5), "The edit must offer the item's text")
        text.typeText(" edited")
        app.descendants(matching: .any)[JournalIdentifiers.inboxEditSave].firstMatch.tap()
        let edited = app.staticTexts[written + " edited"].firstMatch
        XCTAssertTrue(edited.waitForExistence(timeout: 15), "The item must show its new text")

        let delete = app.descendants(matching: .any)[JournalIdentifiers.inboxDeleteMenu].firstMatch
        XCTAssertTrue(openMenu(of: edited, showing: delete), "A long press must open the item's menu again")
        delete.tap()
        let confirm = app.descendants(matching: .any)[JournalIdentifiers.inboxDeleteConfirm].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "A deletion must be confirmed")
        confirm.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: edited)
        wait(for: [gone], timeout: 15)
    }

    /// Long-presses `element` until `entry` of its menu shows, for up to fifteen seconds; false when it never does.
    @MainActor
    private func openMenu(of element: XCUIElement, showing entry: XCUIElement) -> Bool {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            element.press(forDuration: 1.2)
            if entry.waitForExistence(timeout: 2) { return true }
        }
        return false
    }

    // MARK: - Helpers
    /// Opens the debug menu of the profile sheet. The production build hides its button until the version label has been
    /// tapped seven times, so the helper taps it when the button is missing.
    @MainActor
    private func openDebugMenu(_ app: XCUIApplication) {
        let debugOpen = app.descendants(matching: .any)[AppIdentifiers.debugOpen].firstMatch
        if !debugOpen.waitForExistence(timeout: 3) {
            let version = app.descendants(matching: .any)[AppIdentifiers.profileVersion].firstMatch
            XCTAssertTrue(version.waitForExistence(timeout: 10), "The profile sheet must show the version label")
            for _ in 0..<7 { version.tap() }
        }
        XCTAssertTrue(debugOpen.waitForExistence(timeout: 10), "The profile sheet must offer the debug menu")
        debugOpen.tap()
    }

    /// Swipes the list up until `row` can be tapped, at most ten times: a list makes its rows as they come on screen.
    @MainActor
    private static func scrollToFind(_ row: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<10 where !(row.exists && row.isHittable) {
            app.swipeUp()
        }
    }

    /// The day `offset` days from today on this device, `YYYY-MM-DD`.
    private static func day(_ offset: Int) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        let date = Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date()
        return formatter.string(from: date)
    }

    /// How far apart the middles of two frames are, in points.
    private static func distance(_ first: CGRect, _ second: CGRect) -> CGFloat {
        hypot(first.midX - second.midX, first.midY - second.midY)
    }
}
