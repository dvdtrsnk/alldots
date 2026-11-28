import Foundation

// MARK: - Password reset
extension NavigationContext {

    /// Opens the "Set a new password" sheet over the window for `url` when it is a password-reset link
    /// (`PasswordResetLink`), signed in or not, and replaces the sheet of an earlier link. Any other address opens
    /// nothing and closes nothing, and so does a link that arrives while the wake guard blocks the window. The sheets
    /// of the window's stacks are closed first, because a sheet cannot be presented over another.
    func openPasswordReset(_ url: URL) {
        guard !isBlocked, let link = PasswordResetLink(url: url) else { return }
        dismissAllPresented()
        passwordReset.link = link
    }
}
