import DesignSystem
import SwiftUI

/// The glass the diary's axis lies on, made as the calendar's day header is: the paper under it, at the same place and
/// scroll as the page's (`paper`, the haze `pageHeight` tall from the top of the screen), blurred until only its
/// colours remain, made a little more vivid and veiled a little. It lies over a blur of the page scrolled under it,
/// which shows through without its shapes. Only it redraws as the haze moves.
struct JournalHeaderMaterial: View {

    let paper: PaperScroll
    let pageHeight: CGFloat

    var body: some View {
        // The paper hangs from the top of the glass at its full height and is cut to the glass, so it never sizes it.
        Rectangle()
            .fill(.ultraThinMaterial)
            .overlay(alignment: .top) {
                if pageHeight > 0 {
                    PaperPattern(scrolled: paper.offset, pageHeight: pageHeight)
                        .frame(height: pageHeight, alignment: .top)
                        .clipped()
                        .blur(radius: 24, opaque: true)
                        .saturation(1.8)
                        .overlay(.background.opacity(0.12))
                        .opacity(0.85)
                }
            }
            .clipped()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// The line that ends the axis, and that sets off its selected row, as the calendar's day header ends: half a point
/// of the system separator.
struct JournalDivider: View {

    var body: some View {
        Rectangle()
            .fill(.separator)
            .frame(height: 0.5)
            .accessibilityHidden(true)
    }
}
