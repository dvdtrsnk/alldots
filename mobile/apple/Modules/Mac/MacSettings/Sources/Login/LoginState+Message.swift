import CoreKit
import Foundation

// MARK: - Copy
extension LoginState {

    /// What the form says under its fields; nil when there is nothing to say.
    var message: String? {
        switch self {
        case .editing(let resetRequested):
            resetRequested ? String(localized: "login.resetSent", bundle: .module) : nil
        case .signingIn: nil
        case .failed(.rejected): String(localized: "login.error.incomplete", bundle: .module)
        case .failed(.unauthorized): String(localized: "login.error.unauthorized", bundle: .module)
        case .failed(.unavailable): String(localized: "login.error.unavailable", bundle: .module)
        case .failed(.invalidData), .failed(.notFound), .failed(nil):
            String(localized: "login.error.unexpected", bundle: .module)
        case .providerFailed(let provider, .notLinked):
            SettingsWords.text("login.provider.error.notLinked", provider.name)
        case .providerFailed(let provider, .unavailable):
            SettingsWords.text("login.provider.error.unavailable", provider.name)
        case .providerFailed(let provider, .failed):
            SettingsWords.text("login.provider.error.failed", provider.name)
        }
    }

    var isFailure: Bool {
        switch self {
        case .failed, .providerFailed: true
        case .editing, .signingIn: false
        }
    }

    var isSigningIn: Bool {
        if case .signingIn = self { return true }
        return false
    }
}

// MARK: - Reports
extension LoginAction {

    /// The report of how the browser of a Google or Microsoft sign-in ended.
    init(_ outcome: SystemSignIn.BrowserOutcome) {
        self = switch outcome {
        case .returned(let url): .browserReturned(callbackUrl: url)
        case .cancelled: .providerCancelled
        case .failed: .providerFailed
        }
    }

    /// The report of how Apple's sheet ended.
    init(_ outcome: SystemSignIn.AppleOutcome) {
        self = switch outcome {
        case .authorized(let identityToken, let authorizationCode, let givenName, let familyName):
            .appleAuthorized(
                identityToken: identityToken, authorizationCode: authorizationCode, givenName: givenName,
                familyName: familyName
            )
        case .cancelled: .providerCancelled
        case .failed: .providerFailed
        }
    }
}
