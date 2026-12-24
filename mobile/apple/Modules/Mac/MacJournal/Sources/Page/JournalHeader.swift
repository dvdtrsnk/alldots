import MacKit
import SwiftUI

/// The bar the axis lies on, over the top of the page: the page scrolled under it shows through blurred, and only then
/// a hairline ends it, as the one of the page header is right above. The axis is in the middle and no wider than a calm
/// row of periods.
struct JournalHeader<Axis: View>: View {

    // MARK: - Dependencies
    let paper: JournalPaper
    @ViewBuilder let axis: Axis

    // MARK: - Body
    var body: some View {
        axis
            .frame(maxWidth: JournalAxisLayout.maxWidth)
            .frame(maxWidth: .infinity)
            .padding(.top, JournalHeaderLayout.top)
            .padding(.bottom, JournalHeaderLayout.bottom)
            .background {
                // The bright rim of the glass is outside, where it is cut off.
                Color.clear.macGlass(.sidebar, in: .rect).padding(-Self.rim).clipped()
            }
            .overlay(alignment: .bottom) { JournalHeaderLine(paper: paper) }
    }

    private static var rim: CGFloat { 8 }
}

/// Apart from the header, so that a scroll draws only the line again.
private struct JournalHeaderLine: View {

    let paper: JournalPaper

    var body: some View {
        let isOverText = paper.scroll.offset > 0
        MacColors.separator
            .frame(height: 1)
            .opacity(isOverText ? 1 : 0)
            .animation(MacMetrics.animation, value: isOverText)
            .accessibilityHidden(true)
    }
}

enum JournalHeaderLayout {

    static let top: CGFloat = 4
    static let bottom: CGFloat = 8
    static var height: CGFloat { top + JournalAxisLayout.height + bottom }
}
