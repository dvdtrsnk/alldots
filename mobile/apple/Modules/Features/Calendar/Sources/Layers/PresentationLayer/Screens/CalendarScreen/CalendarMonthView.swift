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
    private var zoomMeasures
    @Environment(\.calendarLayerVisibility)
    private var visibility

    // MARK: - State
    /// The first day of the month at the top of the scroll.
    @State private var topMonth: String?
    /// The month the scroll's months are laid out around; moved when the scroll nears either end.
    @State private var anchor: String
    /// Set while a finger moves the scroll or it coasts after one; only then does the month at the top select itself.
    @State private var isScrolledByFinger = false
    @State private var cache = CalendarKeyCache()
    /// The height of a week the person zoomed the month to, kept for the next time.
    @AppStorage(CalendarMonthZoom.storageKey)
    private var storedRowHeight = Double(CalendarMonthZoom.compactHeight)
    /// The height of a week while two fingers zoom it.
    @State private var pinchedRowHeight: CGFloat?
    /// What stays in place while the fingers zoom.
    @State private var pinchAnchor: PinchAnchor?
    /// How far the fingers of a zoom moved together since it began.
    @State private var pinchShift: CGFloat = 0
    /// The weeks going to the height they rest at, after the fingers lifted.
    @State private var settling: Settling?
    /// The width of a day's column.
    @State private var dayWidth: CGFloat = 0
    /// Where the months on the screen and the scroll are, in global coordinates, read when a zoom begins.
    @State private var frames = Frames()
    /// Where the scroll is: at the top of a month while it is scrolled or moved to a month, at a point while a zoom
    /// keeps its anchor in place.
    @State private var position: ScrollPosition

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
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            CalendarMonthHeader(
                title: CalendarDates.monthName(topMonth ?? selectedMonth),
                isCurrent: (topMonth ?? selectedMonth) == CalendarDates.firstOfMonth(state.today)
            )
            let items = itemsByDate
            let rowHeight = rowHeight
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
            .onChange(of: topMonth) { selectTopMonth(force: false) }
            .onChange(of: todayRequests) { goToday() }
            .onChange(of: selectedMonth) { _, month in
                guard month != topMonth else { return }
                if abs(offset(of: month)) > Self.monthsAround - 4 { anchor = month }
                topMonth = month
                if visibility.isShown {
                    withAnimation(.smooth(duration: 0.35)) { position.scrollTo(id: month, anchor: .top) }
                } else {
                    position.scrollTo(id: month, anchor: .top)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CalendarIdentifiers.monthGrid)
    }
}

// MARK: - Zoom
private extension CalendarMonthView {

    /// The point that stays where it is on the screen while the weeks change height: in week `week` of `month`,
    /// `fraction` of the week's height below its top. A point in the month's name above its first week stays as far
    /// above that week (`fraction` negative, in points, which do not grow).
    struct PinchAnchor {
        let month: String
        let week: Int
        let fraction: CGFloat
        let startHeight: CGFloat
        /// How far below the top of the scroll the point stays when the fingers have not moved together.
        let screenY: CGFloat
    }

    /// Where the months and the scroll are on the screen; read only when a zoom begins or Today is tapped, so it
    /// changes no view.
    final class Frames {
        var months: [String: CGRect] = [:]
        var viewport: CGRect = .zero
        /// How much of the scroll's bottom the bars over it cover.
        var bottomInset: CGFloat = 0
        /// Where today's week is while it is laid out.
        var todayWeek: CGRect?
    }

    /// The height of a week: the one the fingers make while they zoom, the kept one otherwise.
    var rowHeight: CGFloat {
        pinchedRowHeight ?? CalendarMonthZoom.restored(storedRowHeight)
    }

    /// Makes the weeks as tall as the fingers say and scrolls so the anchor stays in place, or moves with the fingers
    /// as far as they moved together.
    func zoom(_ fingers: CalendarMonthPinch.Fingers) {
        if settling != nil {
            // Fingers that come back while the weeks settle zoom on from where the weeks are.
            settling = nil
            pinchAnchor = nil
        }
        let start = pinchAnchor ?? startAnchor(fingersY: fingers.startMiddle)
        pinchAnchor = start
        pinchShift = fingers.middle - fingers.startMiddle
        let height = CalendarMonthZoom.pinched(
            from: start?.startHeight ?? rowHeight,
            startDistance: fingers.startDistance,
            distance: fingers.distance
        )
        pinchedRowHeight = height
        if let start { keep(start, rowHeight: height) }
    }

    /// The weeks going from the height the fingers left them at to the one they rest at.
    struct Settling {
        let startHeight: CGFloat
        let endHeight: CGFloat
        /// The first frame the settling drew, from which it is timed: the frames begin a little after the fingers
        /// lift, and timed from the lift the first would already be far on.
        var start: Date?
    }

    /// The fingers lifted: the weeks go to the height they rest at, frame by frame, the anchor kept in place in each.
    /// An animation of the height would not do: the scroll would animate to where the anchor ends up from where it
    /// laid the weeks out first, and the months would jump. The view keeps the month it named, as the system
    /// Calendar's does, until the months are scrolled.
    func settle() {
        guard let height = pinchedRowHeight else { return }
        settling = Settling(startHeight: height, endHeight: CalendarMonthZoom.resting(height))
    }

    /// One frame of the weeks settling.
    func step(at date: Date) {
        guard var settling else { return }
        let start = settling.start ?? date
        if settling.start == nil {
            settling.start = date
            self.settling = settling
        }
        let progress = CalendarMonthZoom.settled(after: date.timeIntervalSince(start))
        let height = progress < 1 ? settling.startHeight + (settling.endHeight - settling.startHeight) * progress
            : settling.endHeight
        pinchedRowHeight = height
        if let pinchAnchor { keep(pinchAnchor, rowHeight: height) }
        guard progress >= 1 else { return }
        storedRowHeight = Double(settling.endHeight)
        pinchedRowHeight = nil
        self.settling = nil
        pinchAnchor = nil
        pinchShift = 0
    }

    /// The point of the month that lies `CalendarMonthZoom.anchorLift(startHeight:)` above the middle of the
    /// fingers, on the screen; nil when no month on the screen holds it.
    func startAnchor(fingersY: CGFloat) -> PinchAnchor? {
        let viewport = frames.viewport
        guard viewport.height > 0 else { return nil }
        let lift = CalendarMonthZoom.anchorLift(startHeight: rowHeight)
        let point = min(max(fingersY - lift, viewport.minY), viewport.maxY)
        guard let (month, frame) = frames.months.first(where: { $0.value.minY <= point && point < $0.value.maxY })
        else { return nil }
        let local = point - frame.minY - Self.labelHeight
        let weeks = CalendarDates.weeks(ofMonth: month).count
        let week = local < 0 ? 0 : min(Int(local / rowHeight), weeks - 1)
        return PinchAnchor(
            month: month,
            week: week,
            fraction: local < 0 ? local : (local - CGFloat(week) * rowHeight) / rowHeight,
            startHeight: rowHeight,
            screenY: point - viewport.minY
        )
    }

    /// Scrolls so the anchor, with weeks `rowHeight` tall, lies where it lay when the zoom began, moved as far as the
    /// fingers moved together. The scroll is positioned by the anchor's week, which it has laid out, rather than by a
    /// distance from its top, which counts months above that it has only estimated. A week is lined up by a point of
    /// it with the same point of the visible area, so that point is the fraction of the week whose place in the week
    /// and in the area differ as the week's top and the area's do. The area reaches `labelHeight` above the scroll,
    /// under the month's name the negative margin hides.
    func keep(_ anchor: PinchAnchor, rowHeight: CGFloat) {
        let inWeek = anchor.fraction < 0 ? anchor.fraction : anchor.fraction * rowHeight
        let top = anchor.screenY + pinchShift - inWeek + Self.labelHeight
        let room = frames.viewport.height + Self.labelHeight - rowHeight
        guard room > 1 else { return }
        position.scrollTo(id: Self.weekID(anchor.month, anchor.week), anchor: UnitPoint(x: 0.5, y: top / room))
    }

    /// The identity of week `index` of `month`, which a zoom scrolls to.
    static func weekID(_ month: String, _ index: Int) -> String { "\(month)-week-\(index)" }
}

// MARK: - Subviews
private extension CalendarMonthView {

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
        // the scroll under the month's name the negative margin hides.
        let height = Self.labelHeight + CGFloat(weeks.count) * rowHeight
        let room = frames.viewport.height + Self.labelHeight
        let point = abs(height - room) < 1 ? 0 : CGFloat(index) * rowHeight / (height - room)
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
