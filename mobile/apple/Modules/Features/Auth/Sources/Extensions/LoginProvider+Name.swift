import CoreKit

extension LoginProvider {

    /// The provider's own name, the same in every language.
    var name: String {
        switch self {
        case .apple: "Apple"
        case .google: "Google"
        case .microsoft: "Microsoft"
        }
    }

    /// The accessibility identifier of the button that signs in with this provider.
    var identifier: String {
        switch self {
        case .apple: AuthIdentifiers.providerApple
        case .google: AuthIdentifiers.providerGoogle
        case .microsoft: AuthIdentifiers.providerMicrosoft
        }
    }
}
