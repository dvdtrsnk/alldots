import SwiftUI

// MARK: - Edge at rest
extension View {

    /// Draws the hard edge under the bars only once this scroll view has content beneath them. At rest its line would
    /// part the page from its own bars. It goes on the scroll view itself, inside `macPage` and `macPageBar`.
    public func macEdgeOnceScrolled() -> some View {
        modifier(MacRestingEdge())
    }
}

private struct MacRestingEdge: ViewModifier {

    @State private var isScrolled = false

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 1 }
                action: { _, new in isScrolled = new }
            // `.automatic` draws no line; hiding the effect leaves it.
            .scrollEdgeEffectStyle(isScrolled ? .hard : .automatic, for: .top)
    }
}
