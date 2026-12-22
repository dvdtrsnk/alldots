import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A labelled field of the sign-in form, whose frame shows the focus.
struct LoginField<Field: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let isFocused: Bool
    @ViewBuilder let field: Field

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            field
                .textFieldStyle(.plain)
                .font(.system(size: 14))
                .padding(.horizontal, 10)
                .frame(height: 34)
                .background(.primary.opacity(0.04), in: .rect(cornerRadius: MacMetrics.Radius.medium))
                .overlay {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                        .strokeBorder(
                            isFocused ? Theme.Colors.appAccent : .primary.opacity(0.14), lineWidth: isFocused ? 2 : 1
                        )
                }
        }
    }
}

/// Signs in with a provider: its mark and "Continue with …".
struct LoginProviderButton: View {

    // MARK: - Dependencies
    let provider: LoginProvider
    let isWorking: Bool
    let action: () -> Void
    @Environment(\.isEnabled)
    private var isEnabled

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if isWorking { ProgressView().controlSize(.small).frame(width: 18) } else { mark.frame(width: 18) }
                Text(verbatim: SettingsWords.text("login.provider.continue", provider.name))
            }
            .font(.system(size: 13, weight: .medium))
            .frame(maxWidth: .infinity)
            .frame(height: 34)
            .macRow(radius: MacMetrics.Radius.medium)
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium).strokeBorder(.primary.opacity(0.14))
            }
            .opacity(isDimmed ? 0.5 : 1)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacSettingsIdentifiers.loginProviderPrefix + provider.identifier)
    }

    /// While another sign-in runs.
    private var isDimmed: Bool { !isEnabled && !isWorking }

    // MARK: - Subviews
    /// Apple's logo, Google's "G" or Microsoft's four squares, in the color of the text.
    @ViewBuilder private var mark: some View {
        switch provider {
        case .apple: Image(systemName: "apple.logo").font(.system(size: 15))
        case .google: Text(verbatim: "G").font(.system(size: 15, weight: .bold, design: .rounded))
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
