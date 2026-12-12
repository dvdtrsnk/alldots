import DesignSystem
import SwiftUI

// MARK: - Backdrop
extension CalendarDayView {

    /// The colours of the shown day's timeline that lie under the header and the bars above it, blurred until only the
    /// colours remain, made a little more vivid and veiled a little, so the header glows with the items it covers
    /// without showing their shapes, on white in light mode and on black in dark mode. Only the follower inside it
    /// redraws as the day scrolls. It is a picture only and takes no touches.
    var headerBackdrop: some View {
        // While the pages move, the glass ends under the all-day area of each page in view, as each page of the system
        // Calendar ends its own header.
        CalendarAllDayStretch(day: shownDay, scroll: dayScroll) { edge in
            headerGlass(height: headerHeight + edge.highest, edge: edge.shifted(by: topBarsHeight + headerHeight))
        }
    }

    func headerGlass(height: CGFloat, edge: CalendarAllDayEdge) -> some View {
        CalendarTimelineFollower(
            frames: frames,
            base: topBarsHeight,
            content: CalendarTimelineColors(
                day: dayState(shownDay),
                geometry: CalendarGeometry(hourHeight: CGFloat(hourHeight))
            )
        )
        .frame(height: topBarsHeight + height + Self.backdropBleed, alignment: .top)
        // On the paper the page shows, so the header glows with its haze as with the items it covers.
        .background(alignment: .top) { CalendarPaperHaze(paper: paper, pageHeight: topBarsHeight + dayHeight) }
        .clipped()
        .blur(radius: 24, opaque: true)
        .saturation(1.8)
        .overlay(.background.opacity(0.12))
        .frame(height: topBarsHeight + height, alignment: .top)
        .clipped()
        .mask(alignment: .topLeading) {
            GeometryReader { proxy in
                HStack(alignment: .top, spacing: 0) {
                    Rectangle().frame(width: proxy.size.width * edge.split, height: max(edge.first, 0))
                    Rectangle().frame(height: max(edge.second, 0))
                }
            }
        }
        // It covers the bars above the day view too, so the glass looks the same from the top of the screen down.
        .offset(y: -topBarsHeight)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// How far below the header the backdrop still takes colour from, so its lower edge does not fade to nothing.
    static var backdropBleed: CGFloat { 48 }
}

/// The paper under the day's header, where the page's haze is: a view of its own, so only it redraws as the haze moves.
private struct CalendarPaperHaze: View {

    let paper: PaperScroll
    let pageHeight: CGFloat

    var body: some View {
        PaperPattern(scrolled: paper.offset, pageHeight: pageHeight)
            .frame(height: pageHeight, alignment: .top)
    }
}
