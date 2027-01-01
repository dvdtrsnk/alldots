import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the bridges' mappings between Kotlin and Swift values with Kotlin values built here. Both
/// modules declare most of these type names, so each is qualified with its module.
final class SharedMappingTests: XCTestCase {

    // MARK: - Failures
    @MainActor
    func testEveryKotlinFailureKindMaps() {
        XCTAssertEqual(CoreKit.FailureKind(SharedSDK.FailureKind.unavailable), .unavailable)
        XCTAssertEqual(CoreKit.FailureKind(SharedSDK.FailureKind.invalidData), .invalidData)
        XCTAssertEqual(CoreKit.FailureKind(SharedSDK.FailureKind.unauthorized), .unauthorized)
        XCTAssertEqual(CoreKit.FailureKind(SharedSDK.FailureKind.notFound), .notFound)
        XCTAssertEqual(CoreKit.FailureKind(SharedSDK.FailureKind.rejected), .rejected)
    }

    // MARK: - Session
    @MainActor
    func testSessionMapsEveryPhase() {
        XCTAssertEqual(SharedSessionScreenModel.state(sessionState(.restoring)), .restoring)
        XCTAssertEqual(SharedSessionScreenModel.state(sessionState(.signedOut)), .signedOut)
        XCTAssertEqual(SharedSessionScreenModel.state(sessionState(.unreachable)), .unreachable)
        XCTAssertEqual(
            SharedSessionScreenModel.state(
                sessionState(.signedIn, email: "a@b.cz", role: "admin", serverUrl: "https://s.example", signIn: 1)
            ),
            .signedIn(SessionUser(email: "a@b.cz", role: "admin", serverUrl: "https://s.example", signIn: 1))
        )
    }

    @MainActor
    func testSessionSignedInDefaultsTheRoleAndWithoutAnAccountIsSignedOut() {
        XCTAssertEqual(
            SharedSessionScreenModel.state(
                sessionState(.signedIn, email: "a@b.cz", serverUrl: "https://s.example", signIn: 1)
            ),
            .signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example", signIn: 1))
        )
        XCTAssertEqual(SharedSessionScreenModel.state(sessionState(.signedIn)), .signedOut)
        XCTAssertEqual(SharedSessionScreenModel.state(sessionState(.signedIn, email: "a@b.cz")), .signedOut)
        XCTAssertEqual(
            SharedSessionScreenModel.state(sessionState(.signedIn, email: "a@b.cz", serverUrl: "https://s.example")),
            .signedOut
        )
    }

    @MainActor
    func testSessionMapsEveryAction() {
        XCTAssertTrue(SharedSessionScreenModel.action(.retry) is SharedSDK.SessionActionRetry)
        XCTAssertTrue(SharedSessionScreenModel.action(.signOut) is SharedSDK.SessionActionSignOut)
    }

    // MARK: - Login
    @MainActor
    func testLoginMapsEveryPhase() {
        XCTAssertEqual(
            SharedLoginScreenModel.state(loginState(.editing)),
            .editing(resetRequested: false)
        )
        XCTAssertEqual(
            SharedLoginScreenModel.state(loginState(.editing, resetRequested: true)),
            .editing(resetRequested: true)
        )
        XCTAssertEqual(SharedLoginScreenModel.state(loginState(.signingIn)), .signingIn(provider: nil))
        XCTAssertEqual(
            SharedLoginScreenModel.state(loginState(.failed, failure: .unauthorized)),
            .failed(.unauthorized)
        )
        XCTAssertEqual(SharedLoginScreenModel.state(loginState(.failed)), .failed(nil))
    }

    @MainActor
    func testLoginMapsEveryProviderAndProviderFailure() {
        let providers: [(SharedSDK.LoginProvider, CoreKit.LoginProvider)] =
            [(.apple, .apple), (.google, .google), (.microsoft, .microsoft)]
        for (shared, provider) in providers {
            XCTAssertEqual(
                SharedLoginScreenModel.state(loginState(.signingIn, provider: shared)),
                .signingIn(provider: provider)
            )
        }
        let failures: [(SharedSDK.ProviderSignInFailure, CoreKit.ProviderSignInFailure)] =
            [(.notLinked, .notLinked), (.unavailable, .unavailable), (.failed, .failed)]
        for (shared, failure) in failures {
            XCTAssertEqual(
                SharedLoginScreenModel.state(loginState(.failed, provider: .google, providerFailure: shared)),
                .providerFailed(.google, failure)
            )
        }
        XCTAssertEqual(
            SharedLoginScreenModel.state(loginState(.failed, provider: .apple)),
            .providerFailed(.apple, .failed)
        )
    }

    @MainActor
    func testLoginMapsEveryProviderAction() throws {
        let providers: [(CoreKit.LoginProvider, SharedSDK.LoginProvider)] =
            [(.apple, .apple), (.google, .google), (.microsoft, .microsoft)]
        for (provider, shared) in providers {
            let start = try XCTUnwrap(
                SharedLoginScreenModel.action(.signInWith(provider)) as? SharedSDK.LoginActionSignInWith
            )
            XCTAssertEqual(start.provider, shared)
        }
        let returned = try XCTUnwrap(
            SharedLoginScreenModel.action(.browserReturned(callbackUrl: "alldots://sign-in?handoff=c"))
                as? SharedSDK.LoginActionBrowserReturned
        )
        XCTAssertEqual(returned.callbackUrl, "alldots://sign-in?handoff=c")
        let authorized = try XCTUnwrap(
            SharedLoginScreenModel.action(
                .appleAuthorized(identityToken: "t", authorizationCode: "c", givenName: "Jan", familyName: nil)
            ) as? SharedSDK.LoginActionAppleAuthorized
        )
        XCTAssertEqual([authorized.identityToken, authorized.authorizationCode], ["t", "c"])
        XCTAssertEqual(authorized.givenName, "Jan")
        XCTAssertNil(authorized.familyName)
        XCTAssertTrue(SharedLoginScreenModel.action(.providerCancelled) is SharedSDK.LoginActionProviderCancelled)
        XCTAssertTrue(SharedLoginScreenModel.action(.providerFailed) is SharedSDK.LoginActionProviderFailed)
    }

    @MainActor
    func testLoginMapsEveryEffect() {
        XCTAssertEqual(
            SharedLoginScreenModel.effect(SharedSDK.LoginEffectOpenBrowser(url: "https://p.example")),
            .openBrowser(url: "https://p.example")
        )
        XCTAssertEqual(SharedLoginScreenModel.effect(SharedSDK.LoginEffectAskApple(nonce: "n")), .askApple(nonce: "n"))
        XCTAssertEqual(SharedLoginScreenModel.effect(SharedSDK.LoginEffectOpenDebugMenu.shared), .openDebugMenu)
    }

    @MainActor
    func testLoginMapsEveryAction() throws {
        let signIn = try XCTUnwrap(
            SharedLoginScreenModel.action(.signIn(email: "e", password: "p")) as? SharedSDK.LoginActionSignIn
        )
        XCTAssertEqual([signIn.email, signIn.password], ["e", "p"])
        let forgot = try XCTUnwrap(
            SharedLoginScreenModel.action(.forgotPassword(email: "e")) as? SharedSDK.LoginActionForgotPassword
        )
        XCTAssertEqual(forgot.email, "e")
        XCTAssertTrue(SharedLoginScreenModel.action(.edited) is SharedSDK.LoginActionEdited)
        let emailEdited = try XCTUnwrap(
            SharedLoginScreenModel.action(.emailEdited("0000")) as? SharedSDK.LoginActionEmailEdited
        )
        XCTAssertEqual(emailEdited.email, "0000")
    }

    // MARK: - Builders
    func sessionState(
        _ phase: SharedSDK.SessionPhase,
        email: String? = nil,
        role: String? = nil,
        serverUrl: String? = nil,
        signIn: Int32? = nil
    ) -> SharedSDK.SessionState {
        SharedSDK.SessionState(
            phase: phase,
            email: email,
            role: role,
            serverUrl: serverUrl,
            signIn: signIn.map { KotlinInt(int: $0) }
        )
    }

    func loginState(
        _ phase: SharedSDK.LoginPhase,
        failure: SharedSDK.FailureKind? = nil,
        resetRequested: Bool = false,
        provider: SharedSDK.LoginProvider? = nil,
        providerFailure: SharedSDK.ProviderSignInFailure? = nil
    ) -> SharedSDK.LoginState {
        SharedSDK.LoginState(
            phase: phase,
            failure: failure,
            resetRequested: resetRequested,
            provider: provider,
            providerFailure: providerFailure
        )
    }
}
