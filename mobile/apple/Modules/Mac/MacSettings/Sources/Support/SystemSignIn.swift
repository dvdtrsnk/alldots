import AuthenticationServices
import SwiftUI

/// The system's sheets of a sign-in: a provider's page in a browser session until it sends the browser back to the
/// app's scheme, and Apple's own Sign in with Apple. A view builds it from its `webAuthenticationSession` and
/// `authorizationController` environment values, so a sheet belongs to the window the sign-in started in.
struct SystemSignIn {

    // MARK: - Outcome
    enum BrowserOutcome: Equatable {

        case returned(String)
        case cancelled
        case failed
    }

    enum AppleOutcome: Equatable {

        case authorized(identityToken: String, authorizationCode: String, givenName: String?, familyName: String?)
        case cancelled
        case failed
    }

    /// The scheme the server sends the browser back to; the app registers it.
    private static let callbackScheme = "alldots"

    /// The person's own browser session, where a provider may know them already; macOS asks before it shares that one.
    /// A Debug build started with `-AlldotsDebugPrivateBrowser YES` takes a private one, which macOS opens without
    /// asking, so a sign-in can be tried without anybody at the Mac.
    static func browserSession(in defaults: UserDefaults) -> WebAuthenticationSession.BrowserSession? {
        #if DEBUG
        if defaults.bool(forKey: "AlldotsDebugPrivateBrowser") { return .ephemeral }
        #endif
        return nil
    }

    // MARK: - Dependencies
    private let authenticate: @MainActor (URL) async throws -> URL
    private let authorize: @MainActor (String) async throws -> AppleOutcome

    // MARK: - Init
    init(_ session: WebAuthenticationSession, _ controller: AuthorizationController) {
        self.init(
            authenticate: { url in
                try await session.authenticate(
                    using: url, callback: .customScheme(Self.callbackScheme),
                    preferredBrowserSession: Self.browserSession(in: .standard), additionalHeaderFields: [:]
                )
            },
            authorize: { nonce in
                let request = ASAuthorizationAppleIDProvider().createRequest()
                request.requestedScopes = [.fullName, .email]
                request.nonce = nonce
                guard case .appleID(let credential) = try await controller.performRequest(request) else {
                    return .failed
                }
                return Self.outcome(credential)
            }
        )
    }

    /// Answers with the closures instead of the system's sheets, for tests.
    init(
        authenticate: @escaping @MainActor (URL) async throws -> URL,
        authorize: @escaping @MainActor (String) async throws -> AppleOutcome
    ) {
        self.authenticate = authenticate
        self.authorize = authorize
    }

    // MARK: - Methods
    /// Opens `address`; one that is no URL fails without showing anything.
    @MainActor
    func openBrowser(_ address: String) async -> BrowserOutcome {
        guard let url = URL(string: address) else { return .failed }
        do {
            return .returned(try await authenticate(url).absoluteString)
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

    /// An authorization without a readable token or code is a failure; Apple gives the name only the first time.
    private static func outcome(_ credential: ASAuthorizationAppleIDCredential) -> AppleOutcome {
        guard
            let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
            let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) })
        else { return .failed }
        return .authorized(
            identityToken: token, authorizationCode: code, givenName: credential.fullName?.givenName,
            familyName: credential.fullName?.familyName
        )
    }
}

/// The sign-in sheet a view shows, one at a time: a newer one replaces it and it goes with the view that owns it,
/// which owns the model waiting for the outcome too.
@MainActor
final class ShownSignIn: ObservableObject {

    private var task: Task<Void, Never>?

    func show(_ sheet: @escaping @MainActor () async -> Void) {
        task?.cancel()
        task = Task { await sheet() }
    }

    isolated deinit { task?.cancel() }
}
