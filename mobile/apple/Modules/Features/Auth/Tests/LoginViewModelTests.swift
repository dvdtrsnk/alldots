import AuthenticationServices
import CoreKit
import XCTest

@testable import AuthFeature

final class LoginViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        XCTAssertEqual(viewModel.state, .editing(resetRequested: false))
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        defer { observer.cancel() }
        model.publish(.signingIn(provider: nil))
        try await eventually { viewModel.state == .signingIn(provider: nil) }
        model.publish(.failed(.unauthorized))
        try await eventually { viewModel.state == .failed(.unauthorized) }
        XCTAssertEqual(viewModel.state, .failed(.unauthorized))
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        viewModel.signIn(email: "a@b.cz", password: "secret")
        viewModel.forgotPassword(email: "a@b.cz")
        viewModel.emailEdited("0000")
        viewModel.passwordEdited()
        XCTAssertEqual(
            model.actions,
            [
                .signIn(email: "a@b.cz", password: "secret"),
                .forgotPassword(email: "a@b.cz"),
                .emailEdited("0000"),
                .edited
            ]
        )
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedLoginScreenModel?
        var viewModel: LoginViewModel?
        do {
            let model = ScriptedLoginScreenModel(state: .signingIn(provider: nil))
            weakModel = model
            viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    @MainActor
    func testMessagesFollowTheState() {
        XCTAssertNil(LoginState.editing(resetRequested: false).message)
        XCTAssertNil(LoginState.signingIn(provider: nil).message)
        XCTAssertNil(LoginState.signingIn(provider: .google).message)
        XCTAssertNotNil(LoginState.editing(resetRequested: true).message)
        let failures: [FailureKind?] = [.rejected, .unauthorized, .unavailable, .invalidData, .notFound, nil]
        let messages = Set(failures.compactMap { LoginState.failed($0).message })
        // Each typed failure the form can meet has its own text; the rest share the unexpected one.
        XCTAssertEqual(messages.count, 4)
        XCTAssertTrue(LoginState.failed(nil).isFailure)
        XCTAssertFalse(LoginState.signingIn(provider: nil).isFailure)
        XCTAssertTrue(LoginState.signingIn(provider: nil).isSigningIn)
        XCTAssertTrue(LoginState.signingIn(provider: .apple).isSigningIn)
        XCTAssertFalse(LoginState.editing(resetRequested: false).isSigningIn)
    }

    @MainActor
    func testEachProviderFailureHasItsOwnTextNamingTheProvider() throws {
        let texts = try ProviderSignInFailure.allCases.map { failure in
            try XCTUnwrap(LoginState.providerFailed(.microsoft, failure).message)
        }
        XCTAssertEqual(Set(texts).count, ProviderSignInFailure.allCases.count)
        texts.forEach { XCTAssertTrue($0.contains("Microsoft"), $0) }
        XCTAssertTrue(LoginState.providerFailed(.apple, .failed).isFailure)
    }

    @MainActor
    func testOnlyTheRunningProviderIsSigningIn() {
        XCTAssertEqual(LoginState.signingIn(provider: .google).signingInProvider, .google)
        XCTAssertNil(LoginState.signingIn(provider: nil).signingInProvider)
        XCTAssertNil(LoginState.providerFailed(.google, .failed).signingInProvider)
        XCTAssertEqual(Set(LoginProvider.allCases.map(\.identifier)).count, LoginProvider.allCases.count)
    }

    @MainActor
    func testAProviderSignInIsForwarded() {
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        viewModel.signIn(with: .google, providers: providers())
        XCTAssertEqual(model.actions, [.signInWith(.google)])
    }

    @MainActor
    func testTheDebugMenuEffectAsksTheRouterOnceAndReportsNothing() async throws {
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let router = AuthRouterSpy()
        let viewModel = LoginViewModel(model: model, router: router)
        model.emit(.openDebugMenu)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.debugMenus == 1 }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(router.debugMenus, 1, "An effect raised before observation must open the menu once")
        XCTAssertEqual(model.actions, [], "Opening the menu reports nothing to the shared ViewModel")
    }

    @MainActor
    func testEachBrowserOutcomeIsReportedToTheModel() async throws {
        let callback = try XCTUnwrap(URL(string: "alldots://sign-in?handoff=code"))
        let outcomes: [(ProviderSignIn, LoginAction)] = [
            (providers(browser: { _ in callback }), .browserReturned(callbackUrl: callback.absoluteString)),
            (providers(browser: { _ in throw ASWebAuthenticationSessionError(.canceledLogin) }), .providerCancelled),
            (providers(browser: { _ in throw ASWebAuthenticationSessionError(.presentationContextInvalid) }),
             .providerFailed)
        ]
        for (providers, expected) in outcomes {
            let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
            let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
            let observer = Task { await viewModel.observe() }
            defer { observer.cancel() }
            viewModel.signIn(with: .google, providers: providers)
            model.emit(.openBrowser(url: "https://accounts.example/auth"))
            try await eventually { model.actions.last == expected }
        }
    }

    @MainActor
    func testEachAppleOutcomeIsReportedWithTheNonce() async throws {
        let nonces = Recorder()
        let authorized = ProviderSignIn.AppleOutcome.authorized(
            identityToken: "t",
            authorizationCode: "c",
            givenName: "Jan",
            familyName: nil
        )
        let outcomes: [(ProviderSignIn, LoginAction)] = [
            (
                providers(apple: { nonce in
                    nonces.values.append(nonce)
                    return authorized
                }),
                .appleAuthorized(identityToken: "t", authorizationCode: "c", givenName: "Jan", familyName: nil)
            ),
            (providers(apple: { _ in throw ASAuthorizationError(.canceled) }), .providerCancelled),
            (providers(apple: { _ in throw ASAuthorizationError(.failed) }), .providerFailed),
            (providers(apple: { _ in .failed }), .providerFailed)
        ]
        for (providers, expected) in outcomes {
            let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
            let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
            let observer = Task { await viewModel.observe() }
            defer { observer.cancel() }
            viewModel.signIn(with: .apple, providers: providers)
            model.emit(.askApple(nonce: "the-nonce"))
            try await eventually { model.actions.last == expected }
        }
        XCTAssertEqual(nonces.values, ["the-nonce"])
    }

    @MainActor
    func testAnAskBeforeAnyProviderSignInFails() async throws {
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.openBrowser(url: "https://accounts.example/auth"))
        try await eventually { model.actions == [.providerFailed] }
    }

    @MainActor
    func testReleasingTheViewModelClosesTheShownSheet() async throws {
        let sheet = Recorder()
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        var viewModel: LoginViewModel? = LoginViewModel(model: model, router: AuthRouterSpy())
        let observer = Task { [viewModel] in await viewModel?.observe() }
        viewModel?.signIn(with: .google, providers: providers(browser: { url in
            sheet.values.append("shown")
            do {
                try await Task.sleep(for: .seconds(60))
            } catch {
                sheet.values.append("closed")
                throw error
            }
            return url
        }))
        model.emit(.openBrowser(url: "https://accounts.example/auth"))
        try await eventually { sheet.values == ["shown"] }
        observer.cancel()
        await observer.value
        viewModel = nil
        try await eventually { sheet.values == ["shown", "closed"] }
        XCTAssertEqual(model.actions, [.signInWith(.google)])
    }

    @MainActor
    func testOnlyTheSheetOfTheLastAskIsReported() async throws {
        let callback = try XCTUnwrap(URL(string: "alldots://sign-in?handoff=code"))
        let asks = Recorder()
        let model = ScriptedLoginScreenModel(state: .editing(resetRequested: false))
        let viewModel = LoginViewModel(model: model, router: AuthRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.signIn(with: .google, providers: providers(browser: { url in
            asks.values.append(url.absoluteString)
            if url.absoluteString.hasSuffix("first") {
                do {
                    try await Task.sleep(for: .seconds(60))
                } catch {
                    asks.values.append("closed")
                    throw error
                }
            }
            return callback
        }))
        model.emit(.openBrowser(url: "https://accounts.example/first"))
        try await eventually { asks.values.count == 1 }
        model.emit(.openBrowser(url: "https://accounts.example/second"))
        try await eventually { asks.values.contains("closed") && model.actions.count == 2 }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(
            model.actions,
            [.signInWith(.google), .browserReturned(callbackUrl: callback.absoluteString)]
        )
    }

    @MainActor
    func testABrowserAddressThatIsNoURLFailsWithoutOpening() async {
        let opened = Recorder()
        let providers = providers(browser: { url in
            opened.values.append(url.absoluteString)
            return url
        })
        let outcome = await providers.openBrowser("")
        XCTAssertEqual(outcome, .failed)
        XCTAssertEqual(opened.values, [])
    }

    // MARK: - Helpers
    @MainActor
    private func providers(
        browser: @escaping @MainActor (URL) async throws -> URL = { $0 },
        apple: @escaping @MainActor (String) async throws -> ProviderSignIn.AppleOutcome = { _ in .cancelled }
    ) -> ProviderSignIn {
        ProviderSignIn(authenticate: browser, authorize: apple)
    }

    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}

/// Counts the debug menus the login screen asked for.
@MainActor
private final class AuthRouterSpy: AuthRouting {

    // MARK: - Properties
    private(set) var debugMenus = 0

    // MARK: - Protocol conformance
    func showDebugMenu() {
        debugMenus += 1
    }
}

/// What a stubbed sheet was handed, read back on the main actor.
@MainActor
private final class Recorder {

    var values: [String] = []
}
