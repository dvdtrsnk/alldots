import SwiftUI

/// Where the day pages are, for the parts of the day view that ride with them outside the pager: the days of the two
/// pages in view and how far the second has come in, as a share of the width; and how tall each day's all-day area
/// is, measured as it is laid out. Only the views that ride with the pages read the place, so a frame of a move redraws
/// them and nothing else of the day view.
@Observable
@MainActor
final class CalendarDayScroll {

    // MARK: - Properties
    // Each value is set only when it changes, and what is worked out from the place is kept apart from it: a view
    // that reads only the days in view, whether the pages move, the day most in view or the header's edge then
    // redraws when that changes, not in every frame of a move.
    private(set) var leading: String?
    private(set) var trailing: String?
    private(set) var progress: CGFloat = 0
    /// Whether the second page has come into view, so that the pages are not at rest.
    private(set) var isMoving = false
    /// The height of each measured day's all-day area, divider included; zero on a day without one.
    private(set) var allDayHeights: [String: CGFloat] = [:]
    /// The header's lower edge once the pages reported where they are.
    private var edge: CalendarAllDayEdge?
    /// The day most of whose page is in view, once the pages reported where they are.
    private var mostInView: String?

    // MARK: - Methods
    func update(leading: String, trailing: String, progress: CGFloat) {
        if self.leading != leading { self.leading = leading }
        if self.trailing != trailing { self.trailing = trailing }
        if self.progress != progress { self.progress = progress }
        if isMoving != (progress > 0) { isMoving = progress > 0 }
        let mostInView = progress > 0.5 ? trailing : leading
        if self.mostInView != mostInView { self.mostInView = mostInView }
        updateEdge()
    }

    func measure(allDay height: CGFloat, of day: String) {
        guard allDayHeights[day] != height else { return }
        allDayHeights[day] = height
        updateEdge()
    }

    /// The height of `day`'s all-day area, or none before it was measured.
    func allDayHeight(of day: String) -> CGFloat {
        allDayHeights[day] ?? 0
    }

    /// How tall the all-day areas in view are, as the header's lower edge: the first page's, the second's, and the
    /// share of the width where the second page starts. At rest both are the shown page's and the second starts at the
    /// right edge, as it does while two areas of the same height are in view, where it would draw the same edge.
    func visibleAllDayHeights(resting day: String) -> CalendarAllDayEdge {
        if let edge { return edge }
        let height = allDayHeight(of: day)
        return CalendarAllDayEdge(first: height, second: height, split: 1)
    }

    /// The day most of whose page is in view.
    func visibleDay(resting day: String) -> String {
        mostInView ?? day
    }

    /// Where the page of `day` lies across the view, as a share of its width: 0 in place, negative to the left; `nil`
    /// when it is not in view.
    func place(of day: String) -> CGFloat? {
        if day == leading { return -progress }
        if day == trailing, progress > 0 { return 1 - progress }
        return nil
    }
}

// MARK: - Private
private extension CalendarDayScroll {

    func updateEdge() {
        guard let leading else { return }
        let first = allDayHeight(of: leading)
        let second = isMoving ? trailing.map { allDayHeight(of: $0) } ?? first : first
        let edge = CalendarAllDayEdge(first: first, second: second, split: second == first ? 1 : 1 - progress)
        if self.edge != edge { self.edge = edge }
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
