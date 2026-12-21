import SwiftUI

// MARK: - Row
extension View {

    /// Draws this view as a row the pointer can be over: a soft fill under the pointer and a stronger one while it is
    /// selected. The row is one click target from edge to edge.
    public func macRow(isSelected: Bool = false, radius: CGFloat = MacMetrics.Radius.small) -> some View {
        modifier(MacRowModifier(isSelected: isSelected, radius: radius))
    }

    /// Tells `action` whether the pointer is over this view, for controls that show only then.
    public func macHover(_ isHovering: Binding<Bool>) -> some View {
        onHover { isHovering.wrappedValue = $0 }
    }

    /// A tooltip that is also the label of a button that shows only a symbol.
    public func macHelp(_ text: Text) -> some View {
        help(text).accessibilityLabel(text)
    }
}

private struct MacRowModifier: ViewModifier {

    let isSelected: Bool
    let radius: CGFloat
    @State private var isHovering = false

    func body(content: Content) -> some View {
        content
            .background(Color.primary.opacity(opacity), in: .rect(cornerRadius: radius))
            .contentShape(.rect)
            .onHover { isHovering = $0 }
    }

    private var opacity: Double {
        if isSelected { return MacMetrics.Fill.selected }
        return isHovering ? MacMetrics.Fill.hover : 0
    }
}
