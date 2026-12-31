import CoreKit
import XCTest

@testable import Alldots

@MainActor
final class PreviewSupportTests: XCTestCase {

    // MARK: - Fixtures
    private let configuration = PreviewConfiguration(
        serverURL: "https://mini.example.ts.net:44100",
        label: "T12",
        iteration: 3,
        email: "preview-t12@alldots.test",
        password: "secret"
    )

    private func models(selected: ServerEnvironment) -> (SignedInModels, ScriptedServerEnvironmentScreenModel) {
        let models = SignedInModels()
        let environment = ScriptedServerEnvironmentScreenModel(state: .init(selected: selected, isSwitching: false))
        models.scriptedServerEnvironment = environment
        models.scriptedSession = ScriptedSessionScreenModel(state: .signedOut)
        return (models, environment)
    }

    private func isolatedDefaults() -> UserDefaults {
        let suite = "PreviewSupportTests.\(UUID())"
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: suite) }
        return UserDefaults(suiteName: suite) ?? .standard
    }

    private func support(
        defaults: UserDefaults? = nil,
        sessionTimeout: Duration = .seconds(10),
        answers: @escaping @Sendable (String) async -> Bool
    ) -> PreviewSupport {
        PreviewSupport(
            configuration: configuration,
            answers: answers,
            reaching: { $0 },
            retryDelay: .milliseconds(20),
            sessionTimeout: sessionTimeout,
            defaults: defaults ?? isolatedDefaults(),
            log: PreviewLog(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).log"))
        )
    }

    /// Waits until the sign-ins of `support` took `count` login states in all. The scripted model keeps only its newest
    /// state for its observer, so a state published before the last one was taken would replace it.
    private func taken(_ count: Int, by support: PreviewSupport) async throws {
        let states = { support.log.text.components(separatedBy: "login state: ").count - 1 }
        try await eventually { states() == count }
        XCTAssertEqual(states(), count, "The sign-in must follow the state of the form")
    }

    // MARK: - Start
    func testANormalBuildDoesNothing() async {
        let (models, environment) = models(selected: .preview)
        let support = PreviewSupport(configuration: nil, answers: { _ in true })

        await support.start(models: models)
        await support.signInIfNeeded(models: models)

        XCTAssertNil(support.selected)
        XCTAssertEqual(models.serverEnvironmentModels, 0)
        XCTAssertEqual(environment.actions, [])
    }

    func testAnAnsweringPreviewStaysSelected() async {
        let (models, environment) = models(selected: .preview)
        let support = support { _ in true }

        await support.start(models: models)

        XCTAssertEqual(support.selected, .preview)
        XCTAssertEqual(environment.actions, [])
        XCTAssertFalse(support.showsFallbackNotice)
    }

    func testAnotherChosenDeploymentIsNotChecked() async {
        let (models, _) = models(selected: .development)
        let asked = Asked()
        let support = support { _ in
            await asked.add()
            return true
        }

        await support.start(models: models)

        XCTAssertEqual(support.selected, .development)
        let count = await asked.count
        XCTAssertEqual(count, 0)
    }

    func testAPreviewThatAnswersOnTheSecondTryIsKept() async {
        let (models, environment) = models(selected: .preview)
        let asked = Asked()
        let support = support { _ in await asked.add() > 1 }

        await support.start(models: models)

        XCTAssertEqual(support.selected, .preview)
        XCTAssertEqual(environment.actions, [])
        let count = await asked.count
        XCTAssertEqual(count, 2)
    }

    func testAPreviewThatDoesNotAnswerTwiceSwitchesToDevelopmentAndTellsSo() async throws {
        let (models, environment) = models(selected: .preview)
        let support = support { _ in false }

        let starting = Task { await support.start(models: models) }
        try await eventually { environment.actions == [.select(.development)] }
        XCTAssertEqual(environment.actions, [.select(.development)])
        XCTAssertEqual(support.selected, .preview, "The preview stays chosen until the switch ends")
        environment.publish(.init(selected: .development, isSwitching: false))
        await starting.value

        XCTAssertEqual(support.selected, .development)
        XCTAssertTrue(support.showsFallbackNotice)
    }

    // MARK: - Session of another backend
    private func session(email: String, serverUrl: String) -> ScriptedSessionScreenModel {
        ScriptedSessionScreenModel(state: .signedIn(SessionUser(email: email, role: "admin", serverUrl: serverUrl)))
    }

    func testASessionOfAnotherPreviewBackendIsSignedOutOnTheFirstLaunchOfABuild() async throws {
        let (models, _) = models(selected: .preview)
        let session = session(email: "preview-t10@alldots.test", serverUrl: "https://mini.example.ts.net:44100")
        models.scriptedSession = session
        let defaults = isolatedDefaults()

        let starting = Task { await support(defaults: defaults) { _ in true }.start(models: models) }
        try await eventually { session.actions == [.signOut] }
        session.publish(.signedOut)
        await starting.value

        await support(defaults: defaults) { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [.signOut], "The same build checks once")
    }

    func testASignOutThatDoesNotEndInTimeIsCheckedAgainOnTheNextLaunch() async throws {
        let (models, _) = models(selected: .preview)
        let session = session(email: "preview-t10@alldots.test", serverUrl: "https://mini.example.ts.net:44100")
        models.scriptedSession = session
        let defaults = isolatedDefaults()

        await support(defaults: defaults, sessionTimeout: .milliseconds(50)) { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [.signOut])

        let again = Task { await support(defaults: defaults) { _ in true }.start(models: models) }
        try await eventually { session.actions == [.signOut, .signOut] }
        session.publish(.signedOut)
        await again.value
    }

    func testASessionOfTheSameUserOnAnotherAddressIsSignedOut() async throws {
        let (models, _) = models(selected: .preview)
        let session = session(email: configuration.email, serverUrl: "https://mini.example.ts.net/alldots-preview/t10")
        models.scriptedSession = session

        let starting = Task { await support { _ in true }.start(models: models) }
        try await eventually { session.actions == [.signOut] }
        session.publish(.signedOut)
        await starting.value
    }

    func testTheSessionOfThisPreviewIsKept() async {
        let (models, _) = models(selected: .preview)
        let session = session(email: configuration.email, serverUrl: configuration.serverURL + "/")
        models.scriptedSession = session

        await support { _ in true }.start(models: models)

        XCTAssertEqual(session.actions, [])
    }

    func testNoSessionIsTouchedWhenAnotherDeploymentIsChosenOrThePreviewDoesNotAnswer() async throws {
        let (models, environment) = models(selected: .development)
        let session = session(email: "someone@else.cz", serverUrl: "https://other.example")
        models.scriptedSession = session
        await support { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [])

        let (down, downEnvironment) = self.models(selected: .preview)
        down.scriptedSession = session
        let starting = Task { await support { _ in false }.start(models: down) }
        try await eventually { downEnvironment.actions == [.select(.development)] }
        downEnvironment.publish(.init(selected: .development, isSwitching: false))
        await starting.value
        XCTAssertEqual(session.actions, [])
        XCTAssertEqual(environment.actions, [])
    }

    // MARK: - Sign-in
    func testThePreviewUserIsSignedInEachTimeTheFormShowsAndTheCallWaitsForTheEnd() async throws {
        let (models, _) = models(selected: .preview)
        let login = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        models.scriptedLogin = login
        let support = support { _ in true }
        let expected = LoginAction.signIn(email: configuration.email, password: configuration.password)

        let signingIn = Task { await support.signInIfNeeded(models: models) }
        try await eventually { login.actions == [expected] }
        XCTAssertEqual(login.actions, [expected])
        await support.signInIfNeeded(models: models)
        XCTAssertEqual(login.actions, [expected], "A call while a sign-in runs signs nobody in")
        try await taken(1, by: support)
        login.publish(.signingIn(provider: nil))
        try await taken(2, by: support)
        login.publish(.editing(resetRequested: false))
        await signingIn.value

        let again = Task { await support.signInIfNeeded(models: models) }
        try await eventually { login.actions.count == 2 }
        XCTAssertEqual(login.actions, [expected, expected], "The next time the form shows it signs in again")
        try await taken(4, by: support)
        login.publish(.signingIn(provider: nil))
        try await taken(5, by: support)
        login.publish(.editing(resetRequested: false))
        await again.value
    }

    func testChoosingThePreviewWhileTheFormShowsSignsTheUserInOnceAndAgainAfterEachChange() async throws {
        let (models, environment) = models(selected: .production)
        let login = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        models.scriptedLogin = login
        let support = support { _ in true }
        let expected = LoginAction.signIn(email: configuration.email, password: configuration.password)

        let watching = Task { await support.watch(models: models) }
        defer { watching.cancel() }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(login.actions, [], "Production is chosen: nobody is signed in")

        environment.publish(.init(selected: .preview, isSwitching: false))
        try await eventually { login.actions == [expected] }
        try await taken(1, by: support)
        login.publish(.signingIn(provider: nil))
        try await taken(2, by: support)
        login.publish(.editing(resetRequested: false))
        try await Task.sleep(for: .milliseconds(1_500))
        XCTAssertEqual(login.actions, [expected], "A refused sign-in is not repeated while the choice stays")

        environment.publish(.init(selected: .development, isSwitching: false))
        try await Task.sleep(for: .milliseconds(1_200))
        environment.publish(.init(selected: .preview, isSwitching: false))
        try await eventually { login.actions == [expected, expected] }
    }

    func testASignInThatCannotReachTheServerIsTriedAgainButARefusedOneIsNot() async throws {
        let (models, _) = models(selected: .preview)
        let login = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        models.scriptedLogin = login
        let support = support { _ in true }

        let signingIn = Task { await support.signInIfNeeded(models: models) }
        try await eventually { login.actions.count == 1 }
        login.publish(.signingIn(provider: nil))
        try await Task.sleep(for: .milliseconds(30))
        login.publish(.failed(.unavailable))
        try await eventually { login.actions.count == 2 }
        login.publish(.signingIn(provider: nil))
        try await Task.sleep(for: .milliseconds(30))
        login.publish(.failed(.unauthorized))
        await signingIn.value
        XCTAssertEqual(login.actions.count, 2, "Refused credentials end the attempts")
    }

    func testNoSignInHappensOnceTheAppWentBackToProduction() async {
        let (models, environment) = models(selected: .preview)
        let login = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        models.scriptedLogin = login
        let support = support { _ in false }

        let signingIn = Task { await support.signInIfNeeded(models: models) }
        await Task.yield()
        environment.publish(.init(selected: .production, isSwitching: false))
        await signingIn.value

        XCTAssertEqual(login.actions, [])
    }
}

// MARK: - Unreachable session
extension PreviewSupportTests {

    func testASessionThatCannotBeReachedIsSignedOutOnTheFirstLaunchOfABuildAndChecksOnce() async throws {
        let (models, _) = models(selected: .preview)
        let session = ScriptedSessionScreenModel(state: .restoring)
        models.scriptedSession = session
        let defaults = isolatedDefaults()
        let launch = support(defaults: defaults) { _ in true }

        let starting = Task { await launch.start(models: models) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(session.actions, [], "Nothing is signed out while the stored session is still being read")
        session.publish(.unreachable)
        try await eventually { session.actions == [.signOut] }
        session.publish(.signedOut)
        await starting.value
        XCTAssertEqual(session.actions, [.signOut])

        session.publish(.unreachable)
        await support(defaults: defaults) { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [.signOut], "The same build checks once")
    }

    func testASignOutOfAnUnreachableSessionThatDoesNotEndInTimeIsTriedAgainOnTheNextLaunch() async throws {
        let (models, _) = models(selected: .preview)
        let session = ScriptedSessionScreenModel(state: .unreachable)
        models.scriptedSession = session
        let defaults = isolatedDefaults()

        await support(defaults: defaults, sessionTimeout: .milliseconds(50)) { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [.signOut])

        let again = Task { await support(defaults: defaults) { _ in true }.start(models: models) }
        try await eventually { session.actions == [.signOut, .signOut] }
        XCTAssertEqual(session.actions, [.signOut, .signOut])
        session.publish(.signedOut)
        await again.value
    }

    func testTheCheckSignsNoUnreachableSessionOutWhenAnotherDeploymentIsChosenOrThePreviewDoesNotAnswer() async throws {
        let session = ScriptedSessionScreenModel(state: .unreachable)
        let (models, _) = models(selected: .development)
        models.scriptedSession = session
        await support { _ in true }.start(models: models)
        XCTAssertEqual(session.actions, [])

        let (down, environment) = self.models(selected: .preview)
        down.scriptedSession = session
        let starting = Task { await support { _ in false }.start(models: down) }
        try await eventually { environment.actions == [.select(.development)] }
        environment.publish(.init(selected: .development, isSwitching: false))
        await starting.value
        XCTAssertEqual(session.actions, [])
    }
}

// MARK: - Helpers
private actor Asked {

    private(set) var count = 0

    @discardableResult
    func add() -> Int {
        count += 1
        return count
    }
}
