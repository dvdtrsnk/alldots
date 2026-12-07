import SwiftUI

/// Hands its content the lower edge of the all-day areas in view, measured from the shown day's area at rest, for
/// what sizes itself to the header to follow that edge while the day pages move. Only this view reads where the
/// pages are, so a frame of a move redraws its content and nothing else.
struct CalendarAllDayStretch<Content: View>: View {

    // MARK: - Dependencies
    /// The shown day, whose area the header holds at rest.
    let day: String
    let scroll: CalendarDayScroll
    @ViewBuilder let content: (_ edge: CalendarAllDayEdge) -> Content

    // MARK: - Body
    var body: some View {
        content(scroll.visibleAllDayHeights(resting: day).shifted(by: -scroll.allDayHeight(of: day)))
    }
}
