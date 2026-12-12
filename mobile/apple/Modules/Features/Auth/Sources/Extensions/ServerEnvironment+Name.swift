import CoreKit
import SwiftUI

extension ServerEnvironment {

    /// The deployment's name in the debug menu.
    var title: LocalizedStringKey {
        switch self {
        case .production: "serverEnvironment.production"
        case .development: "serverEnvironment.development"
        }
    }

    /// The accessibility identifier of the deployment's row in the debug menu.
    var identifier: String {
        switch self {
        case .production: AuthIdentifiers.serverEnvironmentProduction
        case .development: AuthIdentifiers.serverEnvironmentDevelopment
        }
    }
}
