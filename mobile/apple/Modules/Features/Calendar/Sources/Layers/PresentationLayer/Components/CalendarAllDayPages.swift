import SwiftUI

/// The all-day areas of the days, which ride with the day's pages as the system Calendar's do: each day has its own,
/// as tall as its chips with a line under it, and while the pages move the area of each day in view moves with its
/// page, clipped to the width of the view. A day
/// beside the shown one is laid out out of view, so its area is measured before it comes in. Only the shown day's
/// area takes touches and is read out, and only once the pages rest.
struct CalendarAllDayPages<Row: View>: View {

    // MARK: - Dependencies
    /// The shown day, whose area's height the area takes in the layout.
    let day: String
    let scroll: CalendarDayScroll
    @ViewBuilder let row: (String) -> Row

    // MARK: - State
    @State private var width: CGFloat = 0

    // MARK: - Body
    var body: some View {
        Color.clear
            .frame(maxWidth: .infinity)
            .frame(height: scroll.allDayHeight(of: day))
            .overlay(alignment: .top) { areas }
            .onGeometryChange(for: CGFloat.self, of: { $0.size.width }, action: { width = $0 })
    }
}

// MARK: - Private
private extension CalendarAllDayPages {

    /// The days whose areas are laid out: the ones in view and the shown day's neighbours.
    var days: [String] {
        var days: [String] = []
        let candidates = [
            scroll.leading, scroll.trailing, CalendarDates.shifted(day, by: -1), day, CalendarDates.shifted(day, by: 1)
        ]
        for case let candidate? in candidates where !days.contains(candidate) {
            days.append(candidate)
        }
        return days
    }

    /// The day whose area takes touches: the one in view once the pages rest.
    var restingDay: String? {
        scroll.isMoving ? nil : scroll.leading ?? day
    }

    var areas: some View {
        let height = scroll.visibleAllDayHeights(resting: day).highest
        return ZStack(alignment: .top) {
            ForEach(days, id: \.self) { key in
                area(key)
            }
        }
        .frame(maxWidth: .infinity, alignment: .top)
        .mask(alignment: .top) {
            Rectangle().frame(height: height)
        }
    }

    func area(_ key: String) -> some View {
        let isResting = key == restingDay
        // Before the pages report where they are, the shown day's area is in place; a page out of view lies a width
        // beyond the right edge, where the mask hides it.
        return CalendarPageRide(
            day: key, scroll: scroll, width: width, placeOutOfView: scroll.leading == nil && key == day ? 0 : 2
        ) {
            VStack(spacing: 0) {
                row(key)
                // The line that ends the header, which a day without an area keeps under its title.
                Rectangle()
                    .fill(.separator)
                    .frame(height: Self.divider)
            }
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: { height in
                scroll.measure(allDay: height, of: key)
            })
        }
        .allowsHitTesting(isResting)
        .accessibilityHidden(!isResting)
        .transition(.identity)
    }

    /// The thickness of the line under the area, as the header's other lines.
    static var divider: CGFloat { 0.5 }
}
