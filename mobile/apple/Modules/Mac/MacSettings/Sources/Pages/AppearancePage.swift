import DesignSystem
import MacKit
import SwiftUI

/// The look of the app: the system's, light or dark, shown as three small windows. The choice applies at once to every
/// window and follows the person to their other devices.
struct AppearancePage: View {

    // MARK: - State
    @AppStorage(AppAppearanceKeys.colorScheme)
    private var scheme = AppColorScheme.system

    @AppStorage(MacVimSettings.key)
    private var usesVim = false

    // MARK: - Body
    var body: some View {
        SettingsForm {
            Section {
                HStack(spacing: 18) {
                    ForEach(AppColorScheme.allCases, id: \.self) { option($0) }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            } footer: {
                SettingsFooter("appearance.hint")
            }
            Section {
                Toggle(isOn: $usesVim) { Text("appearance.vim.title", bundle: .module) }
                    .accessibilityIdentifier(MacSettingsIdentifiers.vimMode)
            } footer: {
                SettingsFooter("appearance.vim.hint")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.appearance)
    }

    // MARK: - Subviews
    private func option(_ option: AppColorScheme) -> some View {
        let isSelected = option == scheme
        return Button { scheme = option } label: {
            VStack(spacing: 8) {
                AppearanceWindow(scheme: option)
                    .padding(3)
                    .overlay {
                        RoundedRectangle(cornerRadius: MacMetrics.Radius.row + 3)
                            .strokeBorder(isSelected ? Theme.Colors.appAccent : .clear, lineWidth: 2.5)
                    }
                Text(verbatim: Self.title(of: option)).fontWeight(isSelected ? .semibold : .regular)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacSettingsIdentifiers.appearancePrefix + option.rawValue)
    }

    private static func title(of option: AppColorScheme) -> String {
        switch option {
        case .system: String(localized: "appearance.scheme.system", bundle: .module)
        case .light: String(localized: "appearance.scheme.light", bundle: .module)
        case .dark: String(localized: "appearance.scheme.dark", bundle: .module)
        }
    }
}

/// A small window of the app in `scheme`: light, dark, or half of each for the system's.
private struct AppearanceWindow: View {

    // MARK: - Dependencies
    let scheme: AppColorScheme

    // MARK: - Body
    var body: some View {
        ZStack {
            window.environment(\.colorScheme, scheme == .dark ? .dark : .light)
            if scheme == .system {
                window
                    .environment(\.colorScheme, .dark)
                    .mask { HStack(spacing: 0) { Color.clear; Color.black } }
            }
        }
        .frame(width: 140, height: 88)
        .accessibilityHidden(true)
    }

    // MARK: - Subviews
    private var window: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 3) {
                    ForEach([Color.red, .yellow, .green], id: \.self) { Circle().fill($0).frame(width: 5, height: 5) }
                }
                .padding(.bottom, 3)
                ForEach([22, 28, 18, 25], id: \.self) { line($0, height: 3) }
                Spacer(minLength: 0)
            }
            .padding(7)
            .frame(width: 42, alignment: .leading)
            .background(MacColors.sidebar)
            VStack(alignment: .leading, spacing: 6) {
                Capsule().fill(.primary.opacity(0.6)).frame(width: 40, height: 5)
                line(74, height: 3)
                ForEach([56, 44], id: \.self) { width in
                    HStack(spacing: 4) {
                        RoundedRectangle(cornerRadius: 1.5).fill(Theme.Colors.appAccent).frame(width: 6, height: 6)
                        line(width, height: 3)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 14)
            .padding(.horizontal, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MacColors.page)
        }
        .clipShape(.rect(cornerRadius: MacMetrics.Radius.row))
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.row).strokeBorder(.gray.opacity(0.35), lineWidth: 1)
        }
    }

    private func line(_ width: CGFloat, height: CGFloat) -> some View {
        Capsule().fill(.primary.opacity(0.2)).frame(width: width, height: height)
    }
}

// MARK: - Preview
#Preview {
    AppearancePage().frame(width: 600, height: 300)
}
