import DesignSystem
import SwiftUI

// MARK: - Surfaces
extension View {

    /// A card of the content: `floating`, a hairline, no shadow. The padding inside it is the caller's.
    public func macCard(radius: CGFloat = MacMetrics.Radius.medium) -> some View {
        background(MacColors.floating, in: .rect(cornerRadius: radius))
            .macEdge(MacColors.separator, in: .rect(cornerRadius: radius))
    }

    /// A chip: a value, a person, a file, a filter that is on. It is a label; one that opens a menu or switches is a
    /// button of the kind `.chip`. This view is what stands in it, on one line and in the caption's
    /// size unless it has a font of its own; the chip adds the room around it. `tint` colours the fill, not the text.
    public func macChip(tint: Color? = nil, isSelected: Bool = false) -> some View {
        modifier(MacChipModifier(tint: tint, isSelected: isSelected))
    }

    /// The raised fill of what is chosen in a track inside glass: the active tab of the window.
    public func macRaised(_ isRaised: Bool, in shape: some InsettableShape = .capsule) -> some View {
        background(isRaised ? MacColors.raised : .clear, in: shape).macEdge(isDrawn: isRaised, in: shape)
    }

    /// The shadow of something opaque that floats or is dragged.
    public func macShadow(_ shadow: MacMetrics.Shadow) -> some View {
        self.shadow(
            color: .black.opacity(shadow.opacity),
            radius: shadow.radius,
            x: shadow.offset.width,
            y: shadow.offset.height
        )
    }

    /// The line around a fill: `color` where it has one, and a strong one with Increase Contrast, where a fill of a few
    /// percent has no visible edge. `isDrawn` is false for a control that has no fill at the moment; `contrastWidth`
    /// tells a selected fill from the others, which then have an edge too.
    func macEdge(
        _ color: Color? = nil,
        isDrawn: Bool = true,
        contrastWidth: CGFloat = 1,
        in shape: some InsettableShape
    ) -> some View {
        modifier(MacEdgeModifier(color: color, isDrawn: isDrawn, contrastWidth: contrastWidth, shape: shape))
    }
}

private struct MacChipModifier: ViewModifier {

    let tint: Color?
    let isSelected: Bool

    func body(content: Content) -> some View {
        content
            .font(MacTypography.caption)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .frame(minHeight: 22)
            .background((tint ?? .primary).opacity(opacity), in: .capsule)
            .macEdge(
                isSelected ? (tint ?? .primary).opacity(0.4) : nil,
                contrastWidth: isSelected ? 2 : 1,
                in: .capsule
            )
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var opacity: Double {
        if tint != nil { return isSelected ? Theme.Opacity.selectedFill : 0.12 }
        return isSelected ? MacMetrics.Fill.selected : MacMetrics.Fill.hover
    }
}

private struct MacEdgeModifier<Edge: InsettableShape>: ViewModifier {

    let color: Color?
    let isDrawn: Bool
    let contrastWidth: CGFloat
    let shape: Edge
    @Environment(\.colorSchemeContrast)
    private var contrast

    func body(content: Content) -> some View {
        content.overlay {
            if isDrawn, contrast == .increased {
                shape.strokeBorder(MacColors.contrastEdge, lineWidth: contrastWidth).allowsHitTesting(false)
            } else if isDrawn, let color {
                shape.strokeBorder(color, lineWidth: 1).allowsHitTesting(false)
            }
        }
    }
}

// MARK: - Key
/// A key in the footer of a panel.
public struct MacKeyCap: View {

    // MARK: - Dependencies
    private let key: String

    // MARK: - Init
    public init(_ key: String) {
        self.key = key
    }

    // MARK: - Body
    public var body: some View {
        Text(verbatim: key)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            .frame(minWidth: 20, minHeight: 20)
            .background(
                Color.primary.opacity(MacMetrics.Fill.selected), in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
    }
}
