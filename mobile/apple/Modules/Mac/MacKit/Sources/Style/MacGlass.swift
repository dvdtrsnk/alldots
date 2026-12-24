import SwiftUI

/// What a glass shape is for, which decides how much of the page shows through it.
public enum MacGlassRole: Sendable {

    /// A small shape with symbols, which reacts to a press.
    case control
    /// Text over content that moves.
    case bar
    /// Long text, readable over saturated content.
    case panel
    /// The sidebar, in the warm paper of the brand.
    case sidebar

    fileprivate var glass: Glass {
        switch self {
        case .control: .regular.interactive()
        case .bar: .regular.tint(MacColors.floating.opacity(0.55))
        case .panel: .regular.tint(MacColors.panelTint)
        case .sidebar: .regular.tint(MacColors.sidebar.opacity(0.65))
        }
    }
}

// MARK: - Glass
extension View {

    /// The one way to draw glass in the Mac app. It has the system's shadow and never lies inside other glass or on
    /// something a list repeats or a scroll view moves. `.secondary` in it is stronger than the system's, which glass
    /// makes too faint to read.
    public func macGlass(_ role: MacGlassRole, in shape: some Shape = .capsule) -> some View {
        modifier(MacGlassModifier(role: role, shape: shape))
    }
}

private struct MacGlassModifier<GlassShape: Shape>: ViewModifier {

    let role: MacGlassRole
    let shape: GlassShape

    func body(content: Content) -> some View {
        content
            // The levels are colours: with the `.primary` style as the first one a `Text` keeps the system's others.
            .foregroundStyle(Color.primary, MacColors.secondaryOnGlass, MacColors.tertiaryOnGlass)
            .glassEffect(role.glass, in: shape)
    }
}

// MARK: - Group
/// A capsule of `.macIcon` buttons, and after it a capsule of its own for each view with `macOwnGlass()`. Nothing shows
/// while it has no content.
public struct MacGlassGroup<Content: View>: View {

    // MARK: - Dependencies
    private let content: Content

    // MARK: - Init
    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        Group(subviews: content.buttonStyle(.macIcon)) { views in
            let buttons = views.filter { !$0.containerValues.macHasOwnGlass }
            if !buttons.isEmpty {
                HStack(spacing: 0) { ForEach(buttons) { $0 } }
                    .padding(.horizontal, 2)
                    .frame(height: MacMetrics.Glass.group)
                    .macGlass(.control)
            }
            ForEach(views.filter(\.containerValues.macHasOwnGlass)) { view in
                view.frame(height: MacMetrics.Glass.group).macGlass(.control)
            }
        }
    }
}

// MARK: - Container values
extension ContainerValues {

    @Entry fileprivate var macHasOwnGlass = false
}

// MARK: - Environment
extension EnvironmentValues {

    /// The view is alone on a glass shape, which stands for the fill it draws elsewhere.
    @Entry var macStandsOnOwnGlass = false
}

// MARK: - Own glass
extension View {

    /// Takes this view of a `MacGlassGroup`, such as the search field of a page header, out of the capsule of the
    /// buttons.
    public func macOwnGlass() -> some View {
        environment(\.macStandsOnOwnGlass, true).containerValue(\.macHasOwnGlass, true)
    }
}

// MARK: - Bar
/// The bar that floats over a page: a notice, a selection, a toast, a jump button with text. The caller places it.
public struct MacFloatingBar<Content: View>: View {

    // MARK: - Dependencies
    private let content: Content

    // MARK: - Init
    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: MacMetrics.Spacing.small) { content }
            .font(MacTypography.body)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: MacMetrics.Glass.bar)
            .macTakesClicks(in: MacBarShape())
            .macGlass(.bar, in: MacBarShape())
    }
}

/// A capsule around one line, the corners of a panel around more.
private struct MacBarShape: Shape {

    func path(in rect: CGRect) -> Path {
        let radius = rect.height > MacMetrics.Glass.bar ? MacMetrics.Radius.large : rect.height / 2
        return Path(roundedRect: rect, cornerRadius: radius, style: .continuous)
    }
}

// MARK: - Clicks
extension View {

    /// Takes the clicks that miss the controls of a bar, so that they do not reach the content under it, also when an
    /// `NSView` there reads the mouse itself.
    func macTakesClicks(in shape: some Shape = .rect) -> some View {
        contentShape(shape).onTapGesture {}
    }
}
