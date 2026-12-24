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
        case .bar, .panel: .regular.tint(MacColors.glassTint)
        case .sidebar: .regular.tint(MacColors.sidebar.opacity(0.65))
        }
    }

    /// What covers the glass with Reduce Transparency, as the system's own keeps a tinge of the colours under it.
    fileprivate var cover: Color {
        switch self {
        case .control, .bar, .panel: MacColors.floating
        case .sidebar: MacColors.sidebar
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

    /// `macGlass` for a panel in a window of its own that never is the key one. The system draws glass there as in an
    /// inactive window, grey and without a shadow, so most of it is covered with the colour of a floating surface, and
    /// the window keeps its `hasShadow`.
    public func macPanelGlass(_ role: MacGlassRole, in shape: some Shape = .capsule) -> some View {
        background(MacColors.floating.opacity(0.85), in: shape).macGlass(role, in: shape)
    }
}

private struct MacGlassModifier<GlassShape: Shape>: ViewModifier {

    let role: MacGlassRole
    let shape: GlassShape

    @Environment(\.accessibilityReduceTransparency)
    private var reducesTransparency
    @Environment(\.colorSchemeContrast)
    private var contrast

    func body(content: Content) -> some View {
        content
            // The levels are colours: with the `.primary` style as the first one a `Text` keeps the system's others.
            .foregroundStyle(Color.primary, MacColors.secondaryOnGlass, MacColors.tertiaryOnGlass)
            .environment(\.macIsOnGlass, true)
            .background(reducesTransparency ? role.cover : .clear, in: shape)
            .overlay { shape.stroke(edge, lineWidth: 1).allowsHitTesting(false) }
            .glassEffect(role.glass, in: shape)
    }

    /// In light the rim and the shadow of glass with a white tint do not show on a white page.
    private var edge: Color {
        if contrast == .increased { return MacColors.contrastEdge }
        return role == .bar ? MacColors.separator : .clear
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// This view lies on glass that `macGlass` drew.
    @Entry var macIsOnGlass = false
}

// MARK: - Container values
extension ContainerValues {

    @Entry fileprivate var macStandsApart = false
}

// MARK: - Group
/// Buttons of the kind `.icon` in one capsule of glass, which outside a toolbar no system control draws. A view with
/// `macApart()` stands in its place between the capsules. Nothing shows while it has no content.
public struct MacGlassGroup<Content: View>: View {

    // MARK: - Dependencies
    private let content: Content

    // MARK: - Init
    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        Group(subviews: content.macButton(.icon)) { views in
            ForEach(Self.pieces(of: views), id: \.first?.id) { piece in
                if piece.first?.containerValues.macStandsApart == true {
                    ForEach(piece) { $0 }
                } else {
                    HStack(spacing: 0) { ForEach(piece) { $0 } }
                        .padding(.horizontal, 1)
                        // A single narrow symbol, such as a chevron, still gets a circle.
                        .frame(minWidth: MacMetrics.Glass.group)
                        .frame(height: MacMetrics.Glass.group)
                        .macGlass(.control)
                }
            }
        }
    }

    private static func pieces(of views: SubviewsCollection) -> [[Subview]] {
        views.reduce(into: []) { pieces, view in
            let isApart = view.containerValues.macStandsApart
            if !isApart, let last = pieces.last?.last, !last.containerValues.macStandsApart {
                pieces[pieces.count - 1].append(view)
            } else {
                pieces.append([view])
            }
        }
    }
}

// MARK: - Apart
extension View {

    /// Takes this view of a `MacGlassGroup` out of the capsules, because it brings a shape of its own: a search field,
    /// or a button of the kind `.glass` for an action with text.
    public func macApart() -> some View { containerValue(\.macStandsApart, true) }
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
