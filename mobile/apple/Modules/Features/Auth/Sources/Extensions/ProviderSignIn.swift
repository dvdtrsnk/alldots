import AuthenticationServices
import SwiftUI

/// Shows a provider's sign-in: Google's or Microsoft's page in the system's browser sheet until it sends the browser
/// back to `alldots://sign-in`, or Apple's own Sign in with Apple sheet. The screen builds it from its
/// `webAuthenticationSession` and `authorizationController` environment values, so each sheet is shown over the window
/// of the view that started the sign-in.
struct ProviderSignIn {

    /// How a browser sign-in ended: back at the app with an address, closed by the person, or failed on its own.
    enum BrowserOutcome: Equatable {

        case returned(URL)
        case cancelled
        case failed
    }

    /// What Apple's sheet answered: the token and code of an authorization, or how it ended without one.
    enum AppleOutcome: Equatable {

        case authorized(identityToken: String, authorizationCode: String, givenName: String?, familyName: String?)
        case cancelled
        case failed
    }

    /// The scheme the server sends an app's browser back to; the app target registers it.
    static let callbackScheme = "alldots"

    // MARK: - Dependencies
    private let authenticate: @MainActor (URL) async throws -> URL
    private let authorize: @MainActor (String) async throws -> AppleOutcome

    // MARK: - Init
    init(_ session: WebAuthenticationSession, _ controller: AuthorizationController) {
        authenticate = { url in
            try await session.authenticate(
                using: url,
                callback: .customScheme(Self.callbackScheme),
                preferredBrowserSession: nil,
                additionalHeaderFields: [:]
            )
        }
        authorize = { nonce in
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let result = try await controller.performRequest(request)
            guard case .appleID(let credential) = result else { return .failed }
            return Self.outcome(credential)
        }
    }

    /// Answers with `authenticate` and `authorize` instead of the system's sheets, for tests.
    init(
        authenticate: @escaping @MainActor (URL) async throws -> URL,
        authorize: @escaping @MainActor (String) async throws -> AppleOutcome
    ) {
        self.authenticate = authenticate
        self.authorize = authorize
    }

    // MARK: - Methods
    /// Opens `address`; an address that is no URL fails without showing anything.
    @MainActor
    func openBrowser(_ address: String) async -> BrowserOutcome {
        guard let url = URL(string: address) else { return .failed }
        do {
            return .returned(try await authenticate(url))
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return .cancelled
        } catch is CancellationError {
            return .cancelled
        } catch {
            return .failed
        }
    }

    /// Shows Apple's sheet with `nonce`, which the identity token it answers carries.
    @MainActor
    func askApple(nonce: String) async -> AppleOutcome {
        do {
            return try await authorize(nonce)
        } catch let error as ASAuthorizationError where error.code == .canceled {
            return .cancelled
        } catch is CancellationError {
            return .cancelled
        } catch {
            return .failed
        }
    }
}

// MARK: - Private
private extension ProviderSignIn {

    /// An authorization without a readable token or code is a failure; Apple gives the name only the first time.
    static func outcome(_ credential: ASAuthorizationAppleIDCredential) -> AppleOutcome {
        guard
            let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
            let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) })
        else { return .failed }
        return .authorized(
            identityToken: token,
            authorizationCode: code,
            givenName: credential.fullName?.givenName,
            familyName: credential.fullName?.familyName
        )
    }
}
