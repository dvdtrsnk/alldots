import DesignSystem
import SwiftUI

/// A small round button that shows one symbol, for page headers and the hover controls of rows. Give it a
/// `macHelp(_:)`, which names it.
public struct MacIconButtonStyle: ButtonStyle {

    public func makeBody(configuration: Configuration) -> some View {
        MacFilledLabel(configuration: configuration, shape: .circle, outline: .onRequest) {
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
        MacFilledLabel(configuration: configuration, shape: .capsule, outline: .onRequest) {
            configuration.label
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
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
                in: .rect(cornerRadius: MacMetrics.Radius.row)
            )
            .opacity(isEnabled ? 1 : MacMetrics.disabledOpacity)
            .contentShape(.rect)
    }
}

/// A second action beside the primary one, or a button on a card: a hairline around its text.
public struct MacOutlineButtonStyle: ButtonStyle {

    let tint: Color?

    public func makeBody(configuration: Configuration) -> some View {
        MacFilledLabel(
            configuration: configuration, shape: .rect(cornerRadius: MacMetrics.Radius.row), outline: .always
        ) {
            configuration.label
                .font(MacTypography.bodyStrong)
                .foregroundStyle(tint ?? .primary)
                .padding(.horizontal, 12)
                .frame(minHeight: 28)
        }
    }
}

/// The face of a button that is no more than its label at rest: a fill under the pointer and while it is pressed, the
/// raised fill of a selected segment, and an outline.
struct MacFilledLabel<Face: InsettableShape, Content: View>: View {

    // MARK: - Outline
    enum Outline {

        case never
        /// While the person has macOS show the borders of buttons.
        case onRequest
        case always
    }

    // MARK: - Dependencies
    let configuration: ButtonStyleConfiguration
    let shape: Face
    var isRaised = false
    var outline = Outline.never
    @ViewBuilder let content: Content
    @State private var isHovering = false
    @Environment(\.isEnabled)
    private var isEnabled
    @Environment(\.accessibilityShowButtonShapes)
    private var showsShapes

    // MARK: - Body
    var body: some View {
        content
            .background(fill, in: shape)
            .macEdge(
                hasOutline ? MacColors.outline : nil,
                isDrawn: isRaised || hasOutline,
                in: shape
            )
            .contentShape(.rect)
            .opacity(isEnabled ? 1 : MacMetrics.disabledOpacity)
            .onHover { isHovering = $0 }
    }

    private var hasOutline: Bool {
        switch outline {
        case .never: false
        case .onRequest: showsShapes
        case .always: true
        }
    }

    private var fill: Color {
        if isRaised { return MacColors.raised }
        guard isEnabled else { return .clear }
        if configuration.isPressed { return .primary.opacity(MacMetrics.Fill.pressed) }
        return .primary.opacity(isHovering ? MacMetrics.Fill.hover : 0)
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

// MARK: - Outline
extension ButtonStyle where Self == MacOutlineButtonStyle {

    /// A second action beside the primary one, or a button on a card. `tint` colours its label.
    public static func macOutline(tint: Color? = nil) -> MacOutlineButtonStyle {
        MacOutlineButtonStyle(tint: tint)
    }
}
