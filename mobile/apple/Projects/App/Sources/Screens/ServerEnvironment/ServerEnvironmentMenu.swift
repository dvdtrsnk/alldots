import AuthFeature
import CoreKit
import SwiftUI

/// Shows the window's debug menu sheet, where the deployment the app signs in to is chosen, while its presentation
/// asks for it.
struct ServerEnvironmentMenu: ViewModifier {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @ObservedObject var presentation: ServerEnvironmentPresentation
    /// Runs when the sheet has closed, whatever was chosen in it.
    let onClose: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        let models = models
        content
            .sheet(isPresented: $presentation.isPresented, onDismiss: onClose) {
                AuthScreenFactory.serverEnvironment { models.makeServerEnvironment() }
            }
    }
}

// MARK: - View
extension View {

    /// Shows the debug menu sheet the sign-in form's hidden gesture opens.
    func serverEnvironmentMenu(
        models: any ScreenModelFactory,
        navigation: NavigationContext,
        onClose: @escaping @MainActor () -> Void = {}
    ) -> some View {
        modifier(ServerEnvironmentMenu(models: models, presentation: navigation.serverEnvironment, onClose: onClose))
    }
}
