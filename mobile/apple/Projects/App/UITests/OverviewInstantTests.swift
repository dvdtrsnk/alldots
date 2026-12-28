import XCTest

/// Measures how the pages the Overview leads to open from what the device keeps. The first phase signs in to a server
/// and lets the Overview read its pages ahead; the second starts the app without a connection
/// (`-AlldotsDebugOffline YES`) and opens every target, recording how long the tap took to settle and whether a
/// spinner or an error was still showing. Each result is attached as a line of text.
///
/// The account is read from `ALLDOTS_EMAIL` and `ALLDOTS_PASSWORD` and the server from `ALLDOTS_SERVER`, which
/// `xcodebuild` passes on from the runner's variables of the same names after `TEST_RUNNER_`. The server is
/// `development` unless `ALLDOTS_SERVER` is `preview`, for a build made for a thread's preview: such a build signs its
/// own user in as soon as the preview is picked, so no password is typed and `ALLDOTS_EMAIL` names who must come in.
final class OverviewInstantTests: XCTestCase {

    private static let warmupSeconds: TimeInterval = 90
    private static let settleBudgetSeconds = 1.0
    /// A sheet slides in over about half a second before it is settled.
    private static let sheetBudgetSeconds = 1.3

    private struct Target {
        let name: String
        let rowIdentifier: String
        let screenIdentifier: String
        /// Finds the control that opens the page when it is not a row of the list.
        var opener: ((XCUIApplication) -> XCUIElement)?
        /// Leaves the page when it is not a pushed one.
        var closer: ((XCUIApplication) -> Void)?
        /// A control of the header, which stays where it is when the list scrolls.
        var fixed = false
    }

    private static let collectionOwners = [
        "books", "companies", "emails", "events", "files", "healthRecords", "journal", "movies", "people", "projects",
        "recipes", "tasks", "transcripts",
    ]

    private static var targets: [Target] {
        [
            Target(name: "inbox", rowIdentifier: OverviewIdentifiers.rowPrefix + "inbox", screenIdentifier: InboxIdentifiers.screen),
            Target(name: "mail", rowIdentifier: OverviewIdentifiers.rowPrefix + "mail", screenIdentifier: MailIdentifiers.threadsScreen),
            Target(name: "recordings", rowIdentifier: OverviewIdentifiers.rowPrefix + "recordings", screenIdentifier: RecordingsIdentifiers.recordingsScreen),
            Target(name: "tasks", rowIdentifier: OverviewIdentifiers.rowPrefix + "tasks", screenIdentifier: TasksIdentifiers.screen),
            Target(name: "finance", rowIdentifier: OverviewIdentifiers.rowPrefix + "finance", screenIdentifier: ""),
            Target(name: "allProjects", rowIdentifier: OverviewIdentifiers.rowPrefix + "allProjects", screenIdentifier: CollectionsIdentifiers.collectionScreen),
            Target(
                name: "project.first", rowIdentifier: OverviewIdentifiers.projectPrefix,
                screenIdentifier: "", opener: { $0.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", OverviewIdentifiers.projectPrefix)).element(boundBy: 0) }
            ),
            Target(
                name: "project.second", rowIdentifier: OverviewIdentifiers.projectPrefix,
                screenIdentifier: "", opener: { $0.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", OverviewIdentifiers.projectPrefix)).element(boundBy: 1) }
            ),
            Target(
                name: "profile", rowIdentifier: OverviewIdentifiers.profile, screenIdentifier: AccountIdentifiers.profileScreen,
                closer: { app in app.descendants(matching: .any)[AccountIdentifiers.profileDone].firstMatch.tap() },
                fixed: true
            ),
            Target(
                name: "search", rowIdentifier: OverviewIdentifiers.search, screenIdentifier: OverviewIdentifiers.searchField,
                closer: { app in app.descendants(matching: .any)[OverviewIdentifiers.searchClose].firstMatch.tap() },
                fixed: true
            ),
        ] + collectionOwners.map {
            Target(name: "collection.\($0)", rowIdentifier: OverviewIdentifiers.collectionPrefix + $0, screenIdentifier: CollectionsIdentifiers.collectionScreen)
        }
    }

    override func setUp() {
        super.setUp()
        continueAfterFailure = true
    }

    // MARK: - Phase 1
    @MainActor
    func testA_signInAndWarm() throws {
        let env = ProcessInfo.processInfo.environment
        let email = try XCTUnwrap(env["ALLDOTS_EMAIL"], "ALLDOTS_EMAIL is not set")
        let usesPreview = try isPreview(server: env["ALLDOTS_SERVER"])
        let app = XCUIApplication()
        app.launch()
        if element(app, OverviewIdentifiers.profile).waitForExistence(timeout: 20) {
            if usesPreview { leavePreview(app) } else { signOut(app) }
        }
        // Until the launch cover has uncovered the form, it exists, but a tap does not reach it.
        let form = element(app, AuthIdentifiers.email)
        XCTAssertTrue(form.wait(for: \.isHittable, toEqual: true, timeout: 20), "The sign-in form must show")
        if usesPreview {
            try pick(AuthIdentifiers.serverEnvironmentPreview, in: app)
            expectSignedIn(app, as: email)
        } else if element(app, AuthIdentifiers.email).exists {
            let password = try XCTUnwrap(env["ALLDOTS_PASSWORD"], "ALLDOTS_PASSWORD is not set")
            try pick(AuthIdentifiers.serverEnvironmentDevelopment, in: app)
            try signIn(app, email: email, password: password)
        }
        XCTAssertTrue(element(app, OverviewIdentifiers.screen).waitForExistence(timeout: 60), "Overview must open after sign-in")
        Thread.sleep(forTimeInterval: Self.warmupSeconds)
        attach(app, name: "overview-after-warmup")
        app.terminate()
    }

    // MARK: - Phase 2
    @MainActor
    func testB_everyTargetOpensOffline() {
        let app = XCUIApplication()
        app.launchArguments += ["-AlldotsDebugOffline", "YES"]
        app.launch()
        XCTAssertTrue(element(app, OverviewIdentifiers.screen).waitForExistence(timeout: 30), "Overview must open offline")
        attach(app, name: "overview-offline")
        var lines: [String] = []
        for target in Self.targets {
            lines.append(measure(app, target))
        }
        let report = XCTAttachment(string: lines.joined(separator: "\n"))
        report.name = "instant-report"
        report.lifetime = .keepAlways
        add(report)
        print(lines.joined(separator: "\n"))
    }

    // MARK: - Phase 3
    /// A double tap opens one page, which closes with one step back, and opening it again is as quick as the first time.
    @MainActor
    func testC_doubleTapAndReopen() {
        let app = XCUIApplication()
        app.launchArguments += ["-AlldotsDebugOffline", "YES"]
        app.launch()
        XCTAssertTrue(element(app, OverviewIdentifiers.screen).waitForExistence(timeout: 30), "Overview must open offline")
        var lines: [String] = []
        for name in ["tasks", "mail", "collection.people"] {
            guard let target = Self.targets.first(where: { $0.name == name }), scrollTo(app, target.rowIdentifier) else {
                lines.append("INSTANT|\(name)|ROW-MISSING|double"); continue
            }
            let row = element(app, target.rowIdentifier)
            row.tap()
            if row.exists { row.tap() }
            Thread.sleep(forTimeInterval: 1.0)
            let opened = element(app, target.screenIdentifier).exists
            goBack(app)
            let single = element(app, OverviewIdentifiers.screen).isHittable
            lines.append("INSTANT|\(name)|\(opened && single ? "PASS" : "FAIL")|double tap opened=\(opened) backToOverview=\(single)")
            XCTAssertTrue(opened && single, lines.last ?? "")
            lines.append(measure(app, target))
        }
        print(lines.joined(separator: "\n"))
    }

    // MARK: - Measuring
    @MainActor
    private func measure(_ app: XCUIApplication, _ target: Target) -> String {
        if target.opener != nil || target.fixed { scrollToTop(app) }
        guard target.opener != nil ? scrollToProject(app, target) : (target.fixed ? element(app, target.rowIdentifier).isHittable : scrollTo(app, target.rowIdentifier)) else {
            return "INSTANT|\(target.name)|ROW-MISSING|seen=\(seenRows.sorted().joined(separator: ","))"
        }
        let row = target.opener?(app) ?? element(app, target.rowIdentifier)
        let start = CACurrentMediaTime()
        row.tap()
        var settled = CACurrentMediaTime() - start
        var retapped = false
        if !target.screenIdentifier.isEmpty, !element(app, target.screenIdentifier).exists,
           element(app, OverviewIdentifiers.screen).isHittable {
            retapped = true
            row.tap()
            settled = CACurrentMediaTime() - start
        }
        let spinners = app.activityIndicators.count
        // A target without a screen identifier is shown once the Overview is covered by the page that opened over it.
        let screenShown = target.screenIdentifier.isEmpty
            ? !element(app, OverviewIdentifiers.screen).isHittable
            : element(app, target.screenIdentifier).exists
        let opened = layout(app)
        attach(app, name: "target-\(target.name)")
        Thread.sleep(forTimeInterval: 0.7)
        let first = layout(app)
        Thread.sleep(forTimeInterval: 0.8)
        let later = layout(app)
        let settling = opened.symmetricDifference(first).filter { !$0.contains("|overview.") }.count
        // The Overview underneath keeps animating while the page slides over it; only the page itself counts.
        let moved = first.symmetricDifference(later).filter { !$0.contains("|overview.") && !$0.contains("semp.bubble") && !$0.contains("|Sparkle|") }
        let changed = moved.count
        attach(app, name: "target-\(target.name)-later")
        let failed = element(app, "state.retry").exists
        let loading = element(app, "state.loading").exists
        let stable = changed == 0
        let alertShown = app.alerts.firstMatch.exists
        let budget = target.closer == nil ? Self.settleBudgetSeconds : Self.sheetBudgetSeconds
        let ok = !retapped && spinners == 0 && !loading && !failed && screenShown && stable && !alertShown && settled <= budget
        let verdict = ok ? "PASS" : "FAIL"
        let ids = screenShown ? "" : " ids=" + opened.compactMap { $0.split(separator: "|", omittingEmptySubsequences: false)[safe: 1].map(String.init) }.filter { !$0.isEmpty }.sorted().prefix(14).joined(separator: ",")
        let diff = moved.sorted().prefix(4).joined(separator: " ## ") + ids
        let line = String(
            format: "INSTANT|%@|%@|settled=%.3fs|spinners=%d|loading=%@|error=%@|screen=%@|layoutChanges=%d|settling=%d|alert=%@|retap=%@|%@",
            target.name, verdict, settled, spinners, loading ? "yes" : "no", failed ? "yes" : "no",
            screenShown ? "yes" : "no", changed, settling, alertShown ? "yes" : "no", retapped ? "yes" : "no", diff
        )
        XCTAssertEqual(verdict, "PASS", line)
        if let closer = target.closer { closer(app); _ = element(app, OverviewIdentifiers.screen).waitForExistence(timeout: 5) } else { goBack(app) }
        returnToOverview(app, after: target.name)
        return line
    }

    /// Every element on screen as type, identifier, label and frame, so that two moments can be compared: a difference
    /// is something that moved, appeared or disappeared after the page was shown.
    @MainActor
    private func layout(_ app: XCUIApplication) -> Set<String> {
        var elements: Set<String> = []
        func walk(_ snapshot: XCUIElementSnapshot) {
            let frame = snapshot.frame
            if snapshot.identifier.isEmpty && snapshot.label.isEmpty && frame.width <= 12 && frame.height <= 12 {
                snapshot.children.forEach(walk)
                return
            }
            elements.insert(String(
                format: "%d|%@|%@|%.0f,%.0f,%.0f,%.0f",
                snapshot.elementType.rawValue, snapshot.identifier, snapshot.label,
                frame.minX, frame.minY, frame.width, frame.height
            ))
            snapshot.children.forEach(walk)
        }
        if let snapshot = try? app.snapshot() { walk(snapshot) }
        return elements
    }

    @MainActor
    private func scrollTo(_ app: XCUIApplication, _ identifier: String) -> Bool {
        let row = element(app, identifier)
        // A row that is on screen is brought into the middle band, whichever side of it the row is; a row that is not
        // in the hierarchy is looked for downwards first, then back up.
        for step in 0..<30 {
            seenRows.formUnion(visibleRows(app))
            if row.exists {
                if row.isHittable && clearOfTabBar(row, app) { return true }
                if row.frame.midY < app.frame.height * 0.2 { app.swipeDown(velocity: .slow) } else { app.swipeUp(velocity: .slow) }
            } else if step < 12 {
                app.swipeUp(velocity: .slow)
            } else {
                app.swipeDown(velocity: .slow)
            }
        }
        return false
    }

    /// A row behind the floating tab bar or under the header can be hit, but the tap lands on the bar.
    @MainActor
    private func clearOfTabBar(_ row: XCUIElement, _ app: XCUIApplication) -> Bool {
        (app.frame.height * 0.2)..<(app.frame.height * 0.88) ~= row.frame.midY
    }

    private var seenRows: Set<String> = []

    @MainActor
    private func scrollToTop(_ app: XCUIApplication) {
        for _ in 0..<8 { app.swipeDown(velocity: .fast) }
    }

    @MainActor
    private func scrollToProject(_ app: XCUIApplication, _ target: Target) -> Bool {
        guard let opener = target.opener else { return false }
        for _ in 0..<6 {
            let row = opener(app)
            if row.exists && row.isHittable { return true }
            app.swipeUp(velocity: .slow)
        }
        return false
    }

    @MainActor
    private func visibleRows(_ app: XCUIApplication) -> Set<String> {
        Set(layout(app).compactMap { entry -> String? in
            let parts = entry.split(separator: "|", omittingEmptySubsequences: false)
            guard parts.count > 1, parts[1].hasPrefix("overview.collection.") || parts[1].hasPrefix("overview.row.") else { return nil }
            return String(parts[1])
        })
    }

    @MainActor
    private func goBack(_ app: XCUIApplication) {
        // A notice that appeared by itself blocks the page; it is a finding of its own, so it is closed here.
        let alert = app.alerts.firstMatch
        if alert.exists { alert.buttons.firstMatch.tap() }
        let back = app.navigationBars.buttons.element(boundBy: 0)
        if back.waitForExistence(timeout: 2) { back.tap() }
        _ = element(app, OverviewIdentifiers.screen).waitForExistence(timeout: 5)
    }

    /// A target that did not close would make every later row look missing, so the Overview is reached again and the
    /// stray page is named in the report.
    @MainActor
    private func returnToOverview(_ app: XCUIApplication, after name: String) {
        for _ in 0..<3 where !element(app, OverviewIdentifiers.screen).isHittable {
            XCTFail("The page of \(name) did not close; going back")
            goBack(app)
        }
    }

    // MARK: - Sign in
    /// Signs out of whatever account the device holds, so that the run always starts from the test account.
    @MainActor
    private func signOut(_ app: XCUIApplication) {
        element(app, OverviewIdentifiers.profile).tap()
        let button = element(app, AccountIdentifiers.profileSignOut)
        for _ in 0..<6 where !button.exists || !button.isHittable { app.swipeUp() }
        button.tap()
        // The confirmation is a dialog whose destructive button carries the same words as the row.
        let words = NSPredicate(format: "label CONTAINS[c] 'sign out' OR label CONTAINS[c] 'odhl'")
        Thread.sleep(forTimeInterval: 1.5)
        let confirm = app.buttons.matching(words).allElementsBoundByIndex
            .first { $0.identifier != AccountIdentifiers.profileSignOut }
        confirm?.tap()
    }

    /// Whether `ALLDOTS_SERVER` names the preview; any value the suite does not know fails the test.
    private func isPreview(server: String?) throws -> Bool {
        let name = server ?? "development"
        XCTAssertTrue(["development", "preview"].contains(name), "ALLDOTS_SERVER must be development or preview")
        return name == "preview"
    }

    /// Picks production in the debug menu of the profile sheet, which signs out. Signing out alone would leave the
    /// preview chosen, and the build would sign its user in again before the form could be used.
    @MainActor
    private func leavePreview(_ app: XCUIApplication) {
        element(app, OverviewIdentifiers.profile).tap()
        let debugMenu = element(app, AppIdentifiers.debugOpen)
        XCTAssertTrue(debugMenu.waitForExistence(timeout: 10), "The profile sheet must offer the debug menu")
        debugMenu.tap()
        let production = element(app, AuthIdentifiers.serverEnvironmentProduction)
        XCTAssertTrue(production.waitForExistence(timeout: 10), "The debug menu must offer production")
        production.tap()
    }

    /// Waits for the Overview and checks that the profile sheet names `email`.
    @MainActor
    private func expectSignedIn(_ app: XCUIApplication, as email: String) {
        let profile = element(app, OverviewIdentifiers.profile)
        XCTAssertTrue(profile.waitForExistence(timeout: 60), "The build must sign its preview user in")
        profile.tap()
        XCTAssertTrue(app.staticTexts[email].firstMatch.waitForExistence(timeout: 10), "Another user is signed in")
        element(app, AccountIdentifiers.profileDone).tap()
    }

    /// Opens the debug menu of the sign-in form picks the deployment whose row is `identifier` and closes the menu.
    @MainActor
    private func pick(_ identifier: String, in app: XCUIApplication) throws {
        let emailField = element(app, AuthIdentifiers.email)
        emailField.tap()
        emailField.typeText("0000")
        let signIn = element(app, AuthIdentifiers.signIn)
        for _ in 0..<5 { signIn.tap() }
        let deployment = element(app, identifier)
        XCTAssertTrue(deployment.waitForExistence(timeout: 10), "The debug menu must open and offer the deployment")
        deployment.tap()
        element(app, AuthIdentifiers.serverEnvironmentDone).tap()
    }

    @MainActor
    private func signIn(_ app: XCUIApplication, email: String, password: String) throws {
        let emailField = element(app, AuthIdentifiers.email)
        XCTAssertTrue(emailField.waitForExistence(timeout: 10))
        emailField.tap()
        let current = emailField.value as? String ?? ""
        emailField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        emailField.typeText(email)
        let passwordField = element(app, AuthIdentifiers.password)
        passwordField.tap()
        passwordField.typeText(password)
        element(app, AuthIdentifiers.signIn).tap()
    }

    // MARK: - Helpers
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    @MainActor
    private func attach(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
