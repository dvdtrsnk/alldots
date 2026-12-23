import DesignSystem
import SwiftUI

/// A small square button that shows one symbol, for page headers and the hover controls of rows. Give it a
/// `macHelp(_:)`, which names it.
public struct MacIconButtonStyle: ButtonStyle {

    public func makeBody(configuration: Configuration) -> some View {
        MacFilledLabel(configuration: configuration) {
            configuration.label
                .labelStyle(.iconOnly)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 26, height: 26)
        }
    }
}

/// A text button without a frame until the pointer is over it.
public struct MacQuietButtonStyle: ButtonStyle {

    public func makeBody(configuration: Configuration) -> some View {
        MacFilledLabel(configuration: configuration) {
            configuration.label
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .frame(minHeight: 24)
        }
    }
}

/// The one main button of a form or a popover, in the app's accent.
public struct MacPrimaryButtonStyle: ButtonStyle {

    @Environment(\.isEnabled)
    private var isEnabled

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.bodyStrong)
            .foregroundStyle(.white)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .background(
                Theme.Colors.appAccent.opacity(configuration.isPressed ? 0.8 : 1),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .opacity(isEnabled ? 1 : 0.45)
            .contentShape(.rect)
    }
}

/// The fill of a frameless button under the pointer and while it is pressed.
private struct MacFilledLabel<Content: View>: View {

    let configuration: ButtonStyleConfiguration
    @ViewBuilder let content: Content
    @State private var isHovering = false
    @Environment(\.isEnabled)
    private var isEnabled

    var body: some View {
        content
            .background(Color.primary.opacity(opacity), in: .rect(cornerRadius: MacMetrics.Radius.small))
            .contentShape(.rect)
            .opacity(isEnabled ? 1 : 0.4)
            .onHover { isHovering = $0 }
    }

    private var opacity: Double {
        guard isEnabled else { return 0 }
        if configuration.isPressed { return MacMetrics.Fill.pressed }
        return isHovering ? MacMetrics.Fill.hover + 0.02 : 0
    }
}

// MARK: - Styles
extension ButtonStyle where Self == MacIconButtonStyle {

    public static var macIcon: MacIconButtonStyle { MacIconButtonStyle() }
}

// MARK: - Quiet
extension ButtonStyle where Self == MacQuietButtonStyle {

    public static var macQuiet: MacQuietButtonStyle { MacQuietButtonStyle() }
}

// MARK: - Primary
extension ButtonStyle where Self == MacPrimaryButtonStyle {

    public static var macPrimary: MacPrimaryButtonStyle { MacPrimaryButtonStyle() }
}
