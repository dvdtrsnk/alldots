import CoreKit
import Foundation

extension LoginState {

    /// The notice shown under the form, or `nil` when there is nothing to say.
    var message: String? {
        switch self {
        case .editing(let resetRequested):
            resetRequested ? String(localized: "login.resetSent", bundle: .module) : nil
        case .signingIn:
            nil
        case .failed(let failure):
            switch failure {
            case .rejected: String(localized: "login.error.incomplete", bundle: .module)
            case .unauthorized: String(localized: "login.error.unauthorized", bundle: .module)
            case .unavailable: String(localized: "login.error.unavailable", bundle: .module)
            case .invalidData, .notFound, .none: String(localized: "login.error.unexpected", bundle: .module)
            }
        case .providerFailed(let provider, let failure):
            String(format: Self.template(failure), locale: .current, provider.name)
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

    /// The provider whose sign-in runs, `nil` when none does or the password signs in.
    var signingInProvider: LoginProvider? {
        if case .signingIn(let provider) = self { return provider }
        return nil
    }

    private static func template(_ failure: ProviderSignInFailure) -> String {
        switch failure {
        case .noServer: String(localized: "login.provider.error.noServer", bundle: .module)
        case .notLinked: String(localized: "login.provider.error.notLinked", bundle: .module)
        case .unavailable: String(localized: "login.provider.error.unavailable", bundle: .module)
        case .failed: String(localized: "login.provider.error.failed", bundle: .module)
        }
    }
}
