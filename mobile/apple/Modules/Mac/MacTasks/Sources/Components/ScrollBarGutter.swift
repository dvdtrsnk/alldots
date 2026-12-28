import SwiftUI

// MARK: - Scroll bar
/// A scroll bar that always shows takes its width from the content of its scroll view, but not from the bars over it.
/// A bar whose parts stand in the column of the content leaves the same width free.
extension View {

    /// The view that holds the scroll view and its bars.
    func holdsScrollBarGutter() -> some View { coordinateSpace(.named(ScrollBarGutter.space)) }

    /// Keeps in `gutter` the width that the scroll bar takes from this content, which is as wide as its scroll view
    /// allows.
    func measuresScrollBarGutter(_ gutter: Binding<CGFloat>) -> some View {
        onGeometryChange(for: CGFloat.self) { proxy in
            let holder = proxy.bounds(of: .named(ScrollBarGutter.space))?.width ?? 0
            return max(holder - proxy.size.width, 0)
        } action: { gutter.wrappedValue = $0 }
    }
}

private enum ScrollBarGutter {

    static let space = "scrollBarGutter"
}
