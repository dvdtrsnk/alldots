import AuthFeature
import Foundation

/// Routes of the Auth feature: the sign-in form's debug menu opens as a sheet over the window.
@MainActor
final class AppAuthRouter {

    // MARK: - Dependencies
    private let context: NavigationContext

    // MARK: - Init
    init(context: NavigationContext) {
        self.context = context
    }
}

// MARK: - Protocol conformance
extension AppAuthRouter: AuthRouting {

    func showDebugMenu() {
        context.openDebugMenu()
    }
}
