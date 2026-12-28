#if os(iOS)
import SwiftUI

/// Shows the iOS month grid (`CalendarMonthGridView`) in SwiftUI. The grid lives in `holder`, which the month view
/// keeps, so the grid and where it is scrolled outlive the view's updates. The grid is UIKit because a SwiftUI
/// month lays every week out again on the main thread in every frame of a pinch.
struct CalendarMonthGrid: UIViewRepresentable {

    let holder: CalendarMonthGridHolder
    let content: CalendarMonthGridView.Content

    func makeUIView(context: Context) -> CalendarMonthGridView {
        holder.grid
    }

    func updateUIView(_ grid: CalendarMonthGridView, context: Context) {
        grid.content = content
    }

    /// The callbacks hold the month view, which holds the grid, so they are dropped with the representable.
    static func dismantleUIView(_ grid: CalendarMonthGridView, coordinator: ()) {
        grid.onOpen = nil
        grid.onOpenItem = nil
        grid.onTopMonth = nil
        grid.onFinger = nil
        grid.onScroll = nil
        grid.onMeasures = nil
        grid.onRowHeight = nil
    }
}

/// Keeps the month grid, made the first time it is asked for, and where the grid lies in the calendar's zoom space.
@MainActor
final class CalendarMonthGridHolder {

    private let month: String
    private var made: CalendarMonthGridView?
    /// The grid's top-left corner in the calendar's zoom space.
    var origin = CGPoint.zero {
        didSet { if origin != oldValue { made?.setNeedsLayout() } }
    }

    init(month: String) {
        self.month = month
    }

    var grid: CalendarMonthGridView {
        if let made { return made }
        let grid = CalendarMonthGridView(month: month, rowHeight: CalendarMonthZoom.storedHeight())
        made = grid
        return grid
    }
}
#endif
