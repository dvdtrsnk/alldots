#if os(iOS)
import DesignSystem
import SwiftUI

extension View {

    /// Shows this view, the content of a full-screen cover, as a card of Liquid Glass just inside the display: the same
    /// small gap on every side, corners concentric with the display's, and what the cover lies over visible in the gap
    /// and through the glass. The view must draw no background of its own; those of its lists are hidden here.
    func sempChatCard() -> some View {
        modifier(SempChatCard())
    }
}

/// The card keeps the display's height under the keyboard, which covers its bottom; the screens in it move their own
/// fields above the keyboard.
private struct SempChatCard: ViewModifier {

    // MARK: - Constants
    private static let gap: CGFloat = 8

    // MARK: - Body
    func body(content: Content) -> some View {
        let shape = ConcentricRectangle(corners: .concentric(minimum: .fixed(Theme.Radius.card)))
        content
            .scrollContentBackground(.hidden)
            .clipShape(shape)
            .background { Color.clear.glassEffect(.regular, in: shape) }
            .padding(Self.gap)
            .ignoresSafeArea()
            .presentationBackground(.clear)
    }
}
#endif
