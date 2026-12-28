#if os(iOS)
import CoreKit
import SwiftUI

/// The months on iOS: drawn by `CalendarMonthGridView`, whose zoom Core Animation carries, and told from here what to
/// show, where to scroll and what Today does; the grid tells back which month is at the top and what a finger did.
extension CalendarMonthView {

    func monthGrid(items: [String: [CalendarItem]]) -> some View {
        let holder = gridHolder
        return CalendarMonthGrid(
            holder: holder,
            content: CalendarMonthGridView.Content(items: items, today: state.today, selectedDay: state.selectedDay)
        )
        // The callbacks hold this view's `state`, so they are set again with each selected day.
        .onChange(of: state.selectedDay, initial: true) { connect(holder.grid) }
        .modifier(CalendarMonthPinch(
            isActive: { visibility.isShown },
            onChange: { holder.grid.pinch($0) },
            onEnd: { holder.grid.endPinch() }
        ))
        .onGeometryChange(for: CGPoint.self) { $0.frame(in: .named(CalendarZoomTransition.space)).origin } action: {
            holder.origin = $0
        }
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { frames.bottomInset = $0 }
        // The months run under the bars at the bottom, as a scroll's do.
        .ignoresSafeArea(edges: .bottom)
    }

    /// Scrolls `month` to the top, laying the months out around it when it is not among them or near either end.
    func show(_ month: String, animated: Bool) {
        let grid = gridHolder.grid
        if let index = grid.months.firstIndex(of: month) {
            if index < 4 || index > grid.months.count - 5 { grid.lay(around: month) }
        } else {
            grid.lay(around: month)
        }
        grid.scroll(to: grid.offset(toTopOf: month), animated: animated)
    }

    /// Today, as `CalendarMonthToday` says: opens today or scrolls its week to the top, under the title.
    func goTodayInGrid() {
        let grid = gridHolder.grid
        guard visibility.isShown, grid.zoom.anchor == nil, !grid.isMorphing else { return }
        let today = state.today
        let isShown = CalendarMonthToday.isShown(
            week: grid.todayWeekFrame(),
            viewport: grid.convert(grid.bounds, to: nil),
            bottomInset: frames.bottomInset
        )
        if isShown { return viewModel.navigate(.show(zoom: .day, day: today)) }
        guard let offset = grid.offsetOfTodayWeek() else { return }
        let month = CalendarDates.firstOfMonth(today)
        topMonth = month
        grid.scroll(to: offset, animated: true)
        if selectedMonth != month { viewModel.navigate(.show(zoom: .month, day: today)) }
    }
}

// MARK: - Private
private extension CalendarMonthView {

    func connect(_ grid: CalendarMonthGridView) {
        let holder = gridHolder
        grid.onOpen = { viewModel.navigate(.show(zoom: .day, day: $0)) }
        grid.onOpenItem = { viewModel.gesture(.tap(itemId: $0)) }
        grid.onTopMonth = { topMonth = $0 }
        grid.onFinger = { isFinger in
            isScrolledByFinger = isFinger
            if !isFinger { selectTopMonth(force: true) }
        }
        grid.onScroll = { [paper] old, new, height in paper.follow(from: old, to: new, limit: height) }
        grid.onMeasures = { [zoomMeasures] row, index, day in
            let origin = holder.origin
            zoomMeasures?.monthRow = row.offsetBy(dx: origin.x, dy: origin.y)
            zoomMeasures?.monthRowIndex = index
            zoomMeasures?.monthDay = day.offsetBy(dx: origin.x, dy: origin.y)
        }
        grid.onRowHeight = { storedRowHeight = Double($0) }
    }
}
#endif
