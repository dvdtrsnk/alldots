import DesignSystem
import SwiftUI

/// The glass the axis lies on, over the top of the page: the page scrolled under it shows through blurred, tinted by
/// the paper, and a hairline ends it. The axis is in the middle and no wider than a calm row of periods.
struct JournalHeader<Axis: View>: View {

    // MARK: - Dependencies
    let paper: PaperScroll
    /// How far the glass goes on up over the axis.
    let underlap: CGFloat
    let paperHeight: CGFloat
    @ViewBuilder let axis: Axis

    // MARK: - Body
    var body: some View {
        axis
            .frame(maxWidth: JournalAxisLayout.maxWidth)
            .frame(maxWidth: .infinity)
            .padding(.top, JournalHeaderLayout.top)
            .padding(.bottom, JournalHeaderLayout.bottom)
            .background { JournalHeaderMaterial(paper: paper, height: paperHeight).padding(.top, -underlap) }
            .overlay(alignment: .bottom) {
                Divider().accessibilityHidden(true)
            }
    }
}

enum JournalHeaderLayout {

    static let top: CGFloat = 4
    static let bottom: CGFloat = 8
    static var height: CGFloat { top + JournalAxisLayout.height + bottom }
}

/// The paper at the place of the header, as faint as behind the page, over a blur of the page scrolled under it. Only
/// it redraws as the haze moves.
private struct JournalHeaderMaterial: View {

    let paper: PaperScroll
    /// The height the haze of the paper spans.
    let height: CGFloat

    var body: some View {
        Rectangle()
            .fill(.ultraThinMaterial)
            .overlay(alignment: .top) {
                if height > 0 {
                    PaperPattern(scrolled: paper.offset, pageHeight: height)
                        .frame(height: height, alignment: .top)
                        .compositingGroup()
                        .opacity(0.55)
                }
            }
            .clipped()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
