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
        return (models, environment)
    }

    private func support(answers: @escaping @Sendable (String) async -> Bool) -> PreviewSupport {
        PreviewSupport(
            configuration: configuration,
            answers: answers,
            reaching: { $0 },
            retryDelay: .milliseconds(20),
            log: PreviewLog(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).log"))
        )
    }

    // MARK: - Start
    func testANormalBuildDoesNothing() async {
        let (models, environment) = models(selected: .preview)
        let support = PreviewSupport(configuration: nil, answers: { _ in true })

        await support.start(models: models)
        await support.signInIfNeeded(models: models)

        XCTAssertNil(support.selected)
        XCTAssertNil(support.bannerText)
        XCTAssertEqual(models.serverEnvironmentModels, 0)
        XCTAssertEqual(environment.actions, [])
    }

    func testAnAnsweringPreviewShowsTheBanner() async {
        let (models, environment) = models(selected: .preview)
        let support = support { _ in true }

        await support.start(models: models)

        XCTAssertEqual(support.selected, .preview)
        XCTAssertEqual(support.bannerText, "PREVIEW T12 · 3")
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
        XCTAssertNil(support.bannerText)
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

    func testAPreviewThatDoesNotAnswerTwiceSwitchesToProductionAndTellsSo() async throws {
        let (models, environment) = models(selected: .preview)
        let support = support { _ in false }

        let starting = Task { await support.start(models: models) }
        try await eventually { environment.actions == [.select(.production)] }
        XCTAssertEqual(environment.actions, [.select(.production)])
        XCTAssertEqual(support.selected, .preview, "The preview stays chosen until the switch ends")
        environment.publish(.init(selected: .production, isSwitching: false))
        await starting.value

        XCTAssertEqual(support.selected, .production)
        XCTAssertTrue(support.showsFallbackNotice)
        XCTAssertNil(support.bannerText)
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
        login.publish(.signingIn(provider: nil))
        login.publish(.editing(resetRequested: false))
        await signingIn.value

        let again = Task { await support.signInIfNeeded(models: models) }
        try await eventually { login.actions.count == 2 }
        XCTAssertEqual(login.actions, [expected, expected], "The next time the form shows it signs in again")
        login.publish(.signingIn(provider: nil))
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
        XCTAssertNil(support.bannerText)

        environment.publish(.init(selected: .preview, isSwitching: false))
        try await eventually { login.actions == [expected] }
        XCTAssertEqual(support.bannerText, "PREVIEW T12 · 3")
        login.publish(.signingIn(provider: nil))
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

// MARK: - Helpers
private actor Asked {

    private(set) var count = 0

    @discardableResult
    func add() -> Int {
        count += 1
        return count
    }
}
