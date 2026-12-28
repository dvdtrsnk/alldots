import CoreKit
import SwiftUI

/// The screens of the Auth feature. A screen calls `makeModel` once, when SwiftUI creates its `@StateObject`,
/// and owns that model for as long as SwiftUI keeps the screen.
@MainActor
public enum AuthScreenFactory {

    // MARK: - Screens
    /// The sign-in form; `router` shows its hidden debug menu.
    public static func login(
        makeModel: @escaping @MainActor () -> any LoginScreenModel,
        router: any AuthRouting
    ) -> some View {
        LoginScreen(viewModel: LoginViewModel(model: makeModel(), router: router))
    }

    /// The hidden debug menu of the sign-in form, which chooses the deployment the app signs in to; it closes itself.
    public static func serverEnvironment(
        makeModel: @escaping @MainActor () -> any ServerEnvironmentScreenModel
    ) -> some View {
        ServerEnvironmentScreen(viewModel: ServerEnvironmentViewModel(model: makeModel()))
    }

    /// The deployments the app signs in to as a section of the host app's form, for its in-app debug menu.
    public static func serverEnvironmentSection(
        makeModel: @escaping @MainActor () -> any ServerEnvironmentScreenModel
    ) -> some View {
        ServerEnvironmentSection(viewModel: ServerEnvironmentViewModel(model: makeModel()))
    }

    /// The "Set a new password" sheet of a password-reset link; it closes itself.
    public static func passwordReset(
        makeModel: @escaping @MainActor () -> any PasswordResetScreenModel
    ) -> some View {
        PasswordResetScreen(viewModel: PasswordResetViewModel(model: makeModel()))
    }
}
