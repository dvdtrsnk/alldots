import SwiftUI

/// Where the day pages are, for the parts of the day view that ride with them outside the pager: the days of the two
/// pages in view and how far the second has come in, as a share of the width; and how tall each day's all-day area
/// is, measured as it is laid out. Only the views that ride with the pages read the place, so a frame of a move redraws
/// them and nothing else of the day view.
@Observable
@MainActor
final class CalendarDayScroll {

    // MARK: - Properties
    private(set) var leading: String?
    private(set) var trailing: String?
    private(set) var progress: CGFloat = 0
    /// The height of each measured day's all-day area, divider included; zero on a day without one.
    private(set) var allDayHeights: [String: CGFloat] = [:]

    // MARK: - Methods
    func update(leading: String, trailing: String, progress: CGFloat) {
        self.leading = leading
        self.trailing = trailing
        self.progress = progress
    }

    func measure(allDay height: CGFloat, of day: String) {
        guard allDayHeights[day] != height else { return }
        allDayHeights[day] = height
    }

    /// The height of `day`'s all-day area, or none before it was measured.
    func allDayHeight(of day: String) -> CGFloat {
        allDayHeights[day] ?? 0
    }

    /// How tall the all-day areas in view are, as the header's lower edge: the first page's, the second's, and the
    /// share of the width where the second page starts. At rest both are the shown page's and the second starts at the
    /// right edge.
    func visibleAllDayHeights(resting day: String) -> CalendarAllDayEdge {
        let first = allDayHeight(of: leading ?? day)
        guard let trailing, progress > 0 else { return CalendarAllDayEdge(first: first, second: first, split: 1) }
        return CalendarAllDayEdge(first: first, second: allDayHeight(of: trailing), split: 1 - progress)
    }

    /// The day most of whose page is in view.
    func visibleDay(resting day: String) -> String {
        (progress > 0.5 ? trailing : leading) ?? day
    }

    /// Where the page of `day` lies across the view, as a share of its width: 0 in place, negative to the left; `nil`
    /// when it is not in view.
    func place(of day: String) -> CGFloat? {
        if day == leading { return -progress }
        if day == trailing, progress > 0 { return 1 - progress }
        return nil
    }
}

/// The lower edge of the all-day areas in view: the height of the first page's, of the second's, and the share of the
/// width where the second page starts.
struct CalendarAllDayEdge: Equatable {

    let first: CGFloat
    let second: CGFloat
    let split: CGFloat

    /// The taller of the two.
    var highest: CGFloat { max(first, second) }

    /// The edge lowered or raised by `amount` on both sides.
    func shifted(by amount: CGFloat) -> CalendarAllDayEdge {
        CalendarAllDayEdge(first: first + amount, second: second + amount, split: split)
    }
}
