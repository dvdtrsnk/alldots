import XCTest

extension SmokeFlowTests {

    // MARK: - Tests
    /// The sign-in form hides the debug menu: with `0000` as the e-mail, four taps on Sign in show nothing, the fifth
    /// opens the menu. Development picked there stays picked after the app restarts. Once Development is picked, a
    /// teardown block picks Production again, also when the test failed before its end. It needs the sign-in form,
    /// so it is skipped on a simulator that is signed in.
    @MainActor
    func testTheFifthSignInWithTheDebugCodeOpensTheDebugMenuWhoseChoiceOutlivesARestart() throws {
        let app = XCUIApplication()
        app.launch()
        try openDebugMenu(app)
        let production = element(app, AuthIdentifiers.serverEnvironmentProduction)
        let development = element(app, AuthIdentifiers.serverEnvironmentDevelopment)
        XCTAssertTrue(production.isSelected, "A fresh install signs in to production")
        XCTAssertFalse(development.isSelected)

        development.tap()
        addTeardownBlock { @MainActor in self.restoreProduction() }
        XCTAssertTrue(waitUntilSelected(development), "Development must be picked")
        XCTAssertFalse(production.isSelected)
        element(app, AuthIdentifiers.serverEnvironmentDone).tap()
        XCTAssertTrue(waitUntilGone(element(app, AuthIdentifiers.serverEnvironmentScreen)), "Done must close the menu")

        app.terminate()
        app.launch()
        try openDebugMenu(app)
        XCTAssertTrue(
            element(app, AuthIdentifiers.serverEnvironmentDevelopment).isSelected,
            "The choice must outlive a restart"
        )
    }

    /// Another e-mail between the taps starts the count over: four taps, the e-mail edited to `00000` and back, one tap
    /// opens nothing, four more open the menu. It needs the sign-in form, so it is skipped on a simulator that is
    /// signed in.
    @MainActor
    func testAnotherEMailStartsTheDebugMenuCountOver() throws {
        let app = XCUIApplication()
        app.launch()
        let email = element(app, AuthIdentifiers.email)
        try XCTSkipUnless(email.waitForExistence(timeout: 15), "The app is signed in, so it shows no sign-in form")
        clear(email)
        email.typeText("0000")
        tapSignIn(app, times: 4)
        email.tap()
        email.typeText("0")
        email.typeText(XCUIKeyboardKey.delete.rawValue)
        tapSignIn(app, times: 1)
        XCTAssertFalse(element(app, AuthIdentifiers.serverEnvironmentScreen).exists, "The count must start over")
        tapSignIn(app, times: 4)
        XCTAssertTrue(
            element(app, AuthIdentifiers.serverEnvironmentScreen).waitForExistence(timeout: 10),
            "The fifth tap after the edit must open the menu"
        )
        element(app, AuthIdentifiers.serverEnvironmentDone).tap()
    }
}

// MARK: - Helpers
private extension SmokeFlowTests {

    /// Relaunches the app and picks Production in the debug menu, so a later run starts on the default deployment.
    @MainActor
    func restoreProduction() {
        let app = XCUIApplication()
        app.launch()
        do {
            try openDebugMenu(app)
        } catch {
            XCTFail("The debug menu must open to restore Production: \(error)")
            return
        }
        let production = element(app, AuthIdentifiers.serverEnvironmentProduction)
        production.tap()
        XCTAssertTrue(waitUntilSelected(production), "Production must be picked again")
        element(app, AuthIdentifiers.serverEnvironmentDone).tap()
    }

    func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    /// Types `0000` into the e-mail and taps Sign in five times, checking after each of the first four that the form
    /// shows nothing new.
    @MainActor
    func openDebugMenu(_ app: XCUIApplication) throws {
        let email = element(app, AuthIdentifiers.email)
        try XCTSkipUnless(email.waitForExistence(timeout: 15), "The app is signed in, so it shows no sign-in form")
        clear(email)
        email.typeText("0000")
        for press in 1...4 {
            tapSignIn(app, times: 1)
            XCTAssertFalse(element(app, AuthIdentifiers.message).exists, "Tap \(press) must show no notice")
            XCTAssertFalse(element(app, AuthIdentifiers.serverEnvironmentScreen).exists, "Tap \(press) opened the menu")
        }
        tapSignIn(app, times: 1)
        XCTAssertTrue(
            element(app, AuthIdentifiers.serverEnvironmentScreen).waitForExistence(timeout: 10),
            "The fifth tap must open the debug menu"
        )
    }

    @MainActor
    func tapSignIn(_ app: XCUIApplication, times: Int) {
        let button = element(app, AuthIdentifiers.signIn)
        for _ in 0..<times { button.tap() }
    }

    /// Empties `field`, once the launch cover has uncovered it: until then it exists, but a tap does not reach it.
    @MainActor
    func clear(_ field: XCUIElement) {
        XCTAssertTrue(waitUntilHittable(field), "The launch cover must uncover the form")
        field.tap()
        let text = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
    }

    @MainActor
    func waitUntilHittable(_ element: XCUIElement) -> Bool {
        let hittable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isHittable == true"), object: element)
        return XCTWaiter.wait(for: [hittable], timeout: 10) == .completed
    }

    @MainActor
    func waitUntilSelected(_ element: XCUIElement) -> Bool {
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isSelected == true"), object: element)
        return XCTWaiter.wait(for: [selected], timeout: 10) == .completed
    }

    @MainActor
    func waitUntilGone(_ element: XCUIElement) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        return XCTWaiter.wait(for: [gone], timeout: 10) == .completed
    }
}
