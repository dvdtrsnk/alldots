import SwiftUI

// MARK: - Bars
extension View {

    /// Pins `bar` under the page header; the content scrolls beneath it. The bar is as wide as the page and takes every
    /// click on it. More than one stack.
    public func macPageBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
        modifier(MacBarModifier(edge: .top, bar: bar()))
    }

    /// Pins `bar` at the bottom of the page; the content scrolls beneath it. The bar is as wide as the page and takes
    /// every click on it.
    public func macBottomBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
        modifier(MacBarModifier(edge: .bottom, bar: bar()))
    }

    /// Lays the view out between the bars, with a hairline under them. For a page that scrolls in two directions, has
    /// headers of its own or is AppKit.
    public func macKeepsClearOfBars() -> some View {
        modifier(MacClearOfBars())
    }
}

private struct MacBarModifier<Bar: View>: ViewModifier {

    let edge: VerticalEdge
    let bar: Bar

    func body(content: Content) -> some View {
        content.safeAreaBar(edge: edge, spacing: 0) {
            bar.frame(maxWidth: .infinity).macTakesClicks()
        }
    }
}

/// SwiftUI extends a scroll view under a bar only when it touches the edge of the safe area. The hairline keeps it off
/// the top edge and a point of padding off the leading one.
private struct MacClearOfBars: ViewModifier {

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            MacColors.separator.frame(height: 1)
            content.padding(.leading, 1).clipped()
        }
    }
}
