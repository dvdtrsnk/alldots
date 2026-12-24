import CoreKit
import MacKit
import SwiftUI

/// A labelled field of the sign-in form.
struct LoginField<Field: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    @ViewBuilder let field: Field

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            field
                .textFieldStyle(.roundedBorder)
                .controlSize(.large)
        }
    }
}

/// Signs in with a provider: its mark and "Continue with …".
struct LoginProviderButton: View {

    // MARK: - Dependencies
    let provider: LoginProvider
    let isWorking: Bool
    let action: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if isWorking { ProgressView().controlSize(.small).frame(width: 18) } else { mark.frame(width: 18) }
                Text(verbatim: SettingsWords.text("login.provider.continue", provider.name))
            }
        }
        .macButton(.second())
        .buttonSizing(.flexible)
        .accessibilityIdentifier(MacSettingsIdentifiers.loginProviderPrefix + provider.identifier)
    }

    // MARK: - Subviews
    /// Apple's logo, Google's "G" or Microsoft's four squares, in the color of the text.
    @ViewBuilder private var mark: some View {
        switch provider {
        case .apple: Image(systemName: "apple.logo").font(.title3)
        case .google: Text(verbatim: "G").font(.system(.title3, design: .rounded, weight: .bold))
        case .microsoft:
            Grid(horizontalSpacing: 1.5, verticalSpacing: 1.5) {
                GridRow { square; square }
                GridRow { square; square }
            }
        }
    }

    private var square: some View { Rectangle().frame(width: 6, height: 6) }
}

// MARK: - Provider
extension LoginProvider {

    /// The provider's own name, the same in every language.
    var name: String {
        switch self {
        case .apple: "Apple"
        case .google: "Google"
        case .microsoft: "Microsoft"
        }
    }

    var identifier: String { name.lowercased() }
}
