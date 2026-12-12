import CoreKit
import DesignSystem
import SwiftUI

/// Months one after another in a vertical scroll, as the system Calendar shows them: each month only its own days by
/// week, Monday first, with its short name above its first day, and the large title naming the month at the top. A
/// month scrolled to the top becomes the selected one; a tap on a day opens it. Two fingers make the weeks taller or
/// shorter as the system Calendar's month does (`CalendarMonthZoom`), and with that what each day shows of its items;
/// the items are edited in the day. Today opens today when it is on the screen and scrolls to it otherwise
/// (`CalendarMonthToday`).
struct CalendarMonthView: View {

    // MARK: - Dependencies
    let state: CalendarState
    let viewModel: CalendarViewModel
    /// Changes with each tap on Today while the month is the shown view.
    let todayRequests: Int
    /// The paper behind the calendar, whose haze goes up and down with this scroll.
    let paper: PaperScroll

    /// Where a change of zoom finds the places it moves between.
    @Environment(\.calendarZoomMeasures)
    var zoomMeasures
    @Environment(\.calendarLayerVisibility)
    var visibility

    // MARK: - State
    /// The first day of the month at the top of the scroll.
    @State var topMonth: String?
    /// The month the scroll's months are laid out around; moved when the scroll nears either end.
    @State var anchor: String
    /// Set while a finger moves the scroll or it coasts after one; only then does the month at the top select itself.
    @State var isScrolledByFinger = false
    @State var cache = CalendarKeyCache()
    /// The height of a week the person zoomed the month to, kept for the next time.
    @AppStorage(CalendarMonthZoom.storageKey)
    var storedRowHeight = Double(CalendarMonthZoom.compactHeight)
    /// The height of a week while two fingers zoom it.
    @State var pinchedRowHeight: CGFloat?
    /// What stays in place while the fingers zoom.
    @State var pinchAnchor: PinchAnchor?
    /// How far the fingers of a zoom moved together since it began.
    @State var pinchShift: CGFloat = 0
    /// The weeks going to the height they rest at, after the fingers lifted.
    @State var settling: Settling?
    /// The width of a day's column.
    @State var dayWidth: CGFloat = 0
    /// Where the months on the screen and the scroll are, in global coordinates, read when a zoom begins.
    @State var frames = Frames()
    /// Where the scroll is: at the top of a month while it is scrolled or moved to a month, at a point while a zoom
    /// keeps its anchor in place.
    @State var position: ScrollPosition
    #if os(iOS)
    /// The grid the months are drawn in on iOS.
    @State var gridHolder: CalendarMonthGridHolder
    #endif

    // MARK: - Init
    init(state: CalendarState, viewModel: CalendarViewModel, todayRequests: Int, paper: PaperScroll) {
        self.state = state
        self.viewModel = viewModel
        self.todayRequests = todayRequests
        self.paper = paper
        let month = CalendarDates.firstOfMonth(state.selectedDay)
        _topMonth = State(initialValue: month)
        _anchor = State(initialValue: month)
        _position = State(initialValue: ScrollPosition(id: month, anchor: .top))
        #if os(iOS)
        _gridHolder = State(initialValue: CalendarMonthGridHolder(month: month))
        #endif
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            CalendarMonthHeader(
                title: CalendarDates.monthName(topMonth ?? selectedMonth),
                onTitle: { zoomMeasures?.monthTitle = $0 },
                onLetters: { zoomMeasures?.monthLetters = $0 }
            )
            let items = itemsByDate
            let rowHeight = rowHeight
            #if os(iOS)
            monthGrid(items: items)
            #else
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(months, id: \.self) { month in
                        section(month, rowHeight: rowHeight, items: items)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                                frames.months[month] = frame
                            }
                    }
                }
                .scrollTargetLayout()
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames.viewport = $0 }
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { frames.bottomInset = $0 }
            .onGeometryChange(for: CGFloat.self) { $0.size.width / 7 } action: { dayWidth = $0 }
            .modifier(CalendarMonthPinch(isActive: { visibility.isShown }, onChange: zoom, onEnd: settle))
            .background {
                if settling != nil {
                    TimelineView(.animation) { context in
                        Color.clear.onChange(of: context.date, initial: true) { _, date in step(at: date) }
                    }
                }
            }
            .scrollIndicators(.hidden)
            .paperScrollFollowing(paper)
            .scrollPosition($position, anchor: .top)
            // The fingers of a zoom move the months themselves, together with the anchor.
            .scrollDisabled(pinchedRowHeight != nil)
            // A month at the top starts with its first week; its short name stays above, under the title.
            .contentMargins(.top, -Self.labelHeight, for: .scrollContent)
            .onScrollPhaseChange { _, phase in
                isScrolledByFinger = phase == .tracking || phase == .interacting || phase == .decelerating
                if phase == .idle { selectTopMonth(force: true) }
            }
            .onChange(of: position.viewID(type: String.self)) { _, month in
                // A zoom positions the scroll by a week, which names no month.
                if let month, months.contains(month) { topMonth = month }
            }
            #endif
        }
        .onChange(of: topMonth) { selectTopMonth(force: false) }
        .onChange(of: todayRequests) { goToday() }
        .onChange(of: selectedMonth) { _, month in
            guard month != topMonth else { return }
            topMonth = month
            #if os(iOS)
            show(month, animated: visibility.isShown)
            #else
            if abs(offset(of: month)) > Self.monthsAround - 4 { anchor = month }
            if visibility.isShown {
                withAnimation(.smooth(duration: 0.35)) { position.scrollTo(id: month, anchor: .top) }
            } else {
                position.scrollTo(id: month, anchor: .top)
            }
            #endif
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CalendarIdentifiers.monthGrid)
    }
}

// MARK: - Subviews
extension CalendarMonthView {

    /// Months laid out on each side of the anchor. The scroll measures every month before the one it shows, so the
    /// months are few and laid out again around the shown one when it nears either end.
    static var monthsAround: Int { 12 }

    /// The height of a month's short name above its first week.
    static var labelHeight: CGFloat { 34 }

    var selectedMonth: String { CalendarDates.firstOfMonth(state.selectedDay) }

    var months: [String] {
        cache.keys(around: anchor) { center in
            (-Self.monthsAround...Self.monthsAround).map { CalendarDates.shiftedMonth(center, by: $0) }
        }
    }

    /// The items of the loaded days by their date, looked up once per update rather than once per day.
    var itemsByDate: [String: [CalendarItem]] {
        Dictionary(state.days.map { ($0.date, $0.items) }, uniquingKeysWith: { first, _ in first })
    }

    /// One month: its short name above the column of its 1st, then its weeks.
    func section(_ month: String, rowHeight: CGFloat, items: [String: [CalendarItem]]) -> some View {
        let weeks = CalendarDates.weeks(ofMonth: month)
        let isCurrent = month == CalendarDates.firstOfMonth(state.today)
        // The height is known from the number of weeks, so the lazy stack sizes the month without laying out its
        // days; they are laid out once the month is near the screen.
        return Color.clear.frame(height: Self.labelHeight + CGFloat(weeks.count) * rowHeight).overlay(alignment: .top) {
            monthContent(month, weeks: weeks, isCurrent: isCurrent, rowHeight: rowHeight, items: items)
        }
    }

    func monthContent(
        _ month: String,
        weeks: [[String?]],
        isCurrent: Bool,
        rowHeight: CGFloat,
        items: [String: [CalendarItem]]
    ) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { column in
                    Text(CalendarDates.monthShortName(month))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(isCurrent ? Theme.Colors.today : .primary)
                        .opacity(column == CalendarDates.isoWeekday(month) - 1 ? 1 : 0)
                        .frame(maxWidth: .infinity)
                }
            }
            .frame(height: Self.labelHeight, alignment: .bottom)
            // A later month's name lies below the selected day's row.
            .modifier(CalendarZoomFade(part: month > selectedMonth ? .below : .above))
            .accessibilityHidden(true)
            ForEach(weeks.indices, id: \.self) { index in
                week(weeks[index], index: index, rowHeight: rowHeight, items: items)
                    .id(Self.weekID(month, index))
            }
        }
    }

    func week(_ dates: [String?], index: Int, rowHeight: CGFloat, items: [String: [CalendarItem]]) -> some View {
        let isKept = dates.contains(state.selectedDay)
        let part: CalendarZoomFade.Part = isKept
            ? .kept
            : (dates.compactMap(\.self).first ?? "") > state.selectedDay ? .below : .above
        return HStack(spacing: 0) {
            ForEach(dates.indices, id: \.self) { column in
                if let date = dates[column] {
                    cell(date, items: items[date] ?? [])
                } else {
                    Color.clear.frame(maxWidth: .infinity)
                }
            }
        }
        .frame(height: rowHeight)
        .modifier(CalendarTodayWeekFrame(isToday: dates.contains(state.today)) { [frames] in frames.todayWeek = $0 })
        // The row of the selected day turns into the day's week strip while the month changes to or from that day.
        .modifier(CalendarZoomFade(part: part))
        .measuresZoomFrame(if: isKept) { frame in
            zoomMeasures?.monthRow = frame
            zoomMeasures?.monthRowIndex = index
        }
    }

    func cell(_ date: String, items: [CalendarItem]) -> some View {
        CalendarMonthCell(
            date: date,
            items: items,
            today: state.today,
            selected: date == state.selectedDay,
            isWeekday: CalendarDates.isoWeekday(date) < 6,
            rowHeight: rowHeight,
            width: dayWidth,
            onOpen: { viewModel.navigate(.show(zoom: .day, day: date)) }
        )
    }

    /// Today, as `CalendarMonthToday` says: opens today or scrolls its week to the top, under the title.
    func goToday() {
        #if os(iOS)
        goTodayInGrid()
        #else
        goTodayInScroll()
        #endif
    }

    func goTodayInScroll() {
        guard visibility.isShown, pinchedRowHeight == nil, settling == nil else { return }
        let today = state.today
        let isShown = CalendarMonthToday.isShown(
            week: frames.todayWeek,
            viewport: frames.viewport,
            bottomInset: frames.bottomInset
        )
        if isShown { return viewModel.navigate(.show(zoom: .day, day: today)) }
        let month = CalendarDates.firstOfMonth(today)
        let weeks = CalendarDates.weeks(ofMonth: month)
        guard let index = weeks.firstIndex(where: { $0.contains(today) }) else { return }
        if abs(offset(of: month)) > Self.monthsAround - 4 { anchor = month }
        topMonth = month
        // The month, which the scroll knows before it lays out its weeks, lined up by the point of it that lies as far
        // below its top as the week's top lies below the top of the visible area, which reaches `labelHeight` above
        // the scroll under the month's name the negative margin hides. A month no taller than that area has no such
        // point; it is shown whole from its top, today's week in it.
        let height = Self.labelHeight + CGFloat(weeks.count) * rowHeight
        let room = frames.viewport.height + Self.labelHeight
        let point = height - room < 1 ? 0 : CGFloat(index) * rowHeight / (height - room)
        withAnimation(.smooth(duration: 0.35)) { position.scrollTo(id: month, anchor: UnitPoint(x: 0.5, y: point)) }
        if selectedMonth != month { viewModel.navigate(.show(zoom: .month, day: today)) }
    }

    /// How many months `month` is from the anchor.
    func offset(of month: String) -> Int {
        (CalendarDates.year(month) - CalendarDates.year(anchor)) * 12
            + CalendarDates.month(month) - CalendarDates.month(anchor)
    }

    /// Selects the month a finger brought to the top, on its day of the selected day's number; at rest (`force`),
    /// also the one a scroll that ended without a finger left there, and lays the months out around it again when it
    /// nears either end.
    func selectTopMonth(force: Bool) {
        guard let topMonth, isScrolledByFinger || force, topMonth != selectedMonth else { return }
        viewModel.navigate(.show(zoom: .month, day: CalendarDates.sameDay(as: state.selectedDay, inMonthOf: topMonth)))
        if force, abs(offset(of: topMonth)) > Self.monthsAround - 4 { anchor = topMonth }
    }
}
