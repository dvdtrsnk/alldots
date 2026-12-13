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
        PreviewSupport(configuration: configuration, answers: answers)
    }

    // MARK: - Start
    func testANormalBuildDoesNothing() async {
        let (models, environment) = models(selected: .preview)
        let support = PreviewSupport(configuration: nil, answers: { _ in true })

        await support.start(models: models)
        await support.signInIfNeeded(models: models)

        XCTAssertEqual(support.backend, .other)
        XCTAssertNil(support.bannerText)
        XCTAssertEqual(models.serverEnvironmentModels, 0)
        XCTAssertEqual(environment.actions, [])
    }

    func testAnAnsweringPreviewShowsTheBanner() async {
        let (models, environment) = models(selected: .preview)
        let support = support { _ in true }

        await support.start(models: models)

        XCTAssertEqual(support.backend, .preview)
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

        XCTAssertEqual(support.backend, .other)
        XCTAssertNil(support.bannerText)
        let count = await asked.count
        XCTAssertEqual(count, 0)
    }

    func testAPreviewThatAnswersOnTheSecondTryIsKept() async {
        let (models, environment) = models(selected: .preview)
        let asked = Asked()
        let support = support { _ in await asked.add() > 1 }

        await support.start(models: models)

        XCTAssertEqual(support.backend, .preview)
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
        XCTAssertEqual(support.backend, .other, "Nothing is decided before the switch ends")
        environment.publish(.init(selected: .production, isSwitching: false))
        await starting.value

        XCTAssertEqual(support.backend, .fellBack)
        XCTAssertTrue(support.showsFallbackNotice)
        XCTAssertNil(support.bannerText)
    }

    // MARK: - Sign-in
    func testTheSignInOfThePreviewUserIsSentOnceAndWaitsForItsEnd() async throws {
        let (models, _) = models(selected: .preview)
        let login = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        models.scriptedLogin = login
        let support = support { _ in true }

        let signingIn = Task { await support.signInIfNeeded(models: models) }
        let expected = [LoginAction.signIn(email: configuration.email, password: configuration.password)]
        try await eventually { login.actions == expected }
        XCTAssertEqual(login.actions, expected)
        login.publish(.signingIn(provider: nil))
        login.publish(.editing(resetRequested: false))
        await signingIn.value

        await support.signInIfNeeded(models: models)
        XCTAssertEqual(login.actions.count, 1, "A second call in the same launch signs nobody in")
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
