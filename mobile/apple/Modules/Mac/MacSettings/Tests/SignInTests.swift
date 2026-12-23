import AuthenticationServices
import CoreKit
@testable import MacSettings
import XCTest

@MainActor
final class SignInTests: XCTestCase {

    private struct Broken: Error {}

    private func system(
        browser: Result<String, any Error> = .failure(Broken()),
        apple: Result<SystemSignIn.AppleOutcome, any Error> = .failure(Broken())
    ) -> SystemSignIn {
        SystemSignIn(
            authenticate: { _ in
                let address = try browser.get()
                return try XCTUnwrap(URL(string: address))
            },
            authorize: { _ in try apple.get() }
        )
    }

    // MARK: - Sheets
    func testTheBrowserReportsTheAddressItCameBackTo() async {
        let outcome = await system(browser: .success("alldots://oauth?code=1")).openBrowser("https://example.com")
        XCTAssertEqual(outcome, .returned("alldots://oauth?code=1"))
        XCTAssertEqual(LoginAction(outcome), .browserReturned(callbackUrl: "alldots://oauth?code=1"))
        XCTAssertEqual(InternetAccountsAction(outcome), .signInReturned(callbackUrl: "alldots://oauth?code=1"))
        XCTAssertEqual(InternetAccountSignIn(outcome), .returned(callbackUrl: "alldots://oauth?code=1"))
    }

    func testAClosedBrowserIsNoFailure() async {
        let closed = ASWebAuthenticationSessionError(.canceledLogin)
        let cancelled = await system(browser: .failure(closed)).openBrowser("https://example.com")
        XCTAssertEqual(cancelled, .cancelled)
        XCTAssertEqual(LoginAction(cancelled), .providerCancelled)
        XCTAssertEqual(InternetAccountsAction(cancelled), .signInCancelled)
        XCTAssertEqual(InternetAccountSignIn(cancelled), .cancelled)
        let failed = await system().openBrowser("https://example.com")
        XCTAssertEqual(failed, .failed)
        XCTAssertEqual(LoginAction(failed), .providerFailed)
        XCTAssertEqual(InternetAccountsAction(failed), .signInFailed)
        XCTAssertEqual(InternetAccountSignIn(failed), .failed)
    }

    func testASignInSharesThePersonsBrowserUnlessItIsStartedWithThePrivateOne() throws {
        let name = "SignInTests.browser"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertNil(SystemSignIn.browserSession(in: defaults))
        defaults.set(true, forKey: "AlldotsDebugPrivateBrowser")
        XCTAssertNotNil(SystemSignIn.browserSession(in: defaults))
    }

    func testAnAddressThatIsNoAddressOpensNothing() async {
        let outcome = await system(browser: .success("alldots://oauth")).openBrowser("")
        XCTAssertEqual(outcome, .failed)
    }

    func testAppleReportsItsCredentialOrHowItEnded() async {
        let credential = SystemSignIn.AppleOutcome.authorized(
            identityToken: "t", authorizationCode: "c", givenName: "Adam", familyName: nil
        )
        let authorized = await system(apple: .success(credential)).askApple(nonce: "n")
        XCTAssertEqual(LoginAction(authorized), .appleAuthorized(
            identityToken: "t", authorizationCode: "c", givenName: "Adam", familyName: nil
        ))
        let closed = await system(apple: .failure(ASAuthorizationError(.canceled))).askApple(nonce: "n")
        XCTAssertEqual(LoginAction(closed), .providerCancelled)
        let failed = await system().askApple(nonce: "n")
        XCTAssertEqual(LoginAction(failed), .providerFailed)
    }

    // MARK: - Words
    func testTheFormSaysWhyASignInFailedAndNothingWhileThereIsNothingToSay() {
        XCTAssertNil(LoginState.editing(resetRequested: false).message)
        XCTAssertNil(LoginState.signingIn(provider: .google).message)
        XCTAssertNotNil(LoginState.editing(resetRequested: true).message)
        XCTAssertFalse(LoginState.editing(resetRequested: true).isFailure)
        let failures: [LoginState] = [.failed(.rejected), .failed(.unauthorized), .failed(.unavailable), .failed(nil)]
            + ProviderSignInFailure.allCases.map { .providerFailed(.google, $0) }
        XCTAssertEqual(Set(failures.compactMap(\.message)).count, failures.count)
        XCTAssertTrue(failures.allSatisfy(\.isFailure))
        XCTAssertEqual(LoginState.providerFailed(.apple, .notLinked).message?.contains("Apple"), true)
    }

    func testARefusedLinkSaysWhyAndCannotBeSentAgain() {
        let reasons: [PasswordResetRefusal] = [.linkInvalid, .linkExpired, .linkUsed, .weakPassword]
        let words = reasons.compactMap { PasswordResetState.refused($0, canSubmit: false).failureMessage }
        XCTAssertEqual(Set(words).count, reasons.count)
        XCTAssertFalse(PasswordResetState.refused(.linkUsed, canSubmit: false).canSubmit)
        XCTAssertTrue(PasswordResetState.refused(.weakPassword, canSubmit: true).canSubmit)
        XCTAssertFalse(PasswordResetState.sending.canSubmit)
        XCTAssertNil(PasswordResetState.done.failureMessage)
    }

    // MARK: - Server
    func testThePreviewIsOfferedOnlyInABuildThatHasOne() {
        let preview = PreviewConfiguration(
            serverURL: "https://preview.example", label: "T1", iteration: 1, email: "a@b.cz", password: "p"
        )
        XCTAssertEqual(ServerEnvironmentSection.offered(preview: nil), [.production, .development])
        XCTAssertEqual(ServerEnvironmentSection.offered(preview: preview), [.production, .development, .preview])
    }
}
