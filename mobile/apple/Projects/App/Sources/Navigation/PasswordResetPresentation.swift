import Combine
import Foundation

/// The "Set a new password" sheet of one window: the password-reset link it shows, or nil while it shows none. The
/// window's `NavigationContext` opens it (`openPasswordReset(_:)`) and closes it with the sheets of the window's
/// stacks, so that what covers the whole window, as the wake guard does, has no sheet above it.
@MainActor
final class PasswordResetPresentation: ObservableObject {

    // MARK: - Published Properties
    /// The link whose sheet the window shows; the sheet sets it to nil when the person closes it.
    @Published var link: PasswordResetLink?
}
