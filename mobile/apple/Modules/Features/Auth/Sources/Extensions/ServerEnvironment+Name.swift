import CoreKit
import SwiftUI

extension ServerEnvironment {

    /// The deployments the debug menu offers: the preview only in a build that has one.
    static func offered(preview: PreviewConfiguration? = .current) -> [ServerEnvironment] {
        allCases.filter { $0 != .preview || preview != nil }
    }

    /// The deployment's name in the debug menu.
    var title: LocalizedStringKey {
        switch self {
        case .production: "serverEnvironment.production"
        case .development: "serverEnvironment.development"
        case .preview: "serverEnvironment.preview"
        }
    }

    /// The accessibility identifier of the deployment's row in the debug menu.
    var identifier: String {
        switch self {
        case .production: AuthIdentifiers.serverEnvironmentProduction
        case .development: AuthIdentifiers.serverEnvironmentDevelopment
        case .preview: AuthIdentifiers.serverEnvironmentPreview
        }
    }
}
