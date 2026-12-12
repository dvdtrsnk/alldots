import SwiftUI

/// Moves its content across the view with the page of `day` while the day pages move, as the parts of the header
/// that ride with the pages do: in place at rest, a width to the left or right as its page lies. Only this view reads
/// where the pages are, so a frame of a move redraws the offset and none of the content.
struct CalendarPageRide<Content: View>: View {

    // MARK: - Dependencies
    let day: String
    let scroll: CalendarDayScroll
    let width: CGFloat
    /// Where the content lies while its page is not in view, as a share of the width.
    let placeOutOfView: CGFloat
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        content
            .offset(x: (scroll.place(of: day) ?? placeOutOfView) * width)
    }
}
