import AuthFeature
import CoreKit
import Foundation
import SwiftUI

/// Hands every URL the system opens the window with to `NavigationContext.openPasswordReset(_:)`, and shows the
/// window's "Set a new password" sheet for the link it opened.
struct PasswordResetLinks: ViewModifier {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    let navigation: NavigationContext
    @ObservedObject var presentation: PasswordResetPresentation

    // MARK: - Body
    func body(content: Content) -> some View {
        let models = models
        let navigation = navigation
        content
            .onOpenURL { navigation.openPasswordReset($0) }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL { navigation.openPasswordReset(url) }
            }
            .sheet(item: $presentation.link) { link in
                AuthScreenFactory.passwordReset {
                    models.makePasswordReset(serverUrl: link.serverUrl, token: link.token)
                }
                .id(link.id)
            }
    }
}

// MARK: - View
extension View {

    /// Shows the "Set a new password" sheet for each password-reset link the window is opened with.
    func passwordResetLinks(models: any ScreenModelFactory, navigation: NavigationContext) -> some View {
        modifier(PasswordResetLinks(models: models, navigation: navigation, presentation: navigation.passwordReset))
    }
}
