import CoreKit
import DesignSystem
import SwiftUI

/// One day: the timeline, which scrolls on under a glass header of the week strip, the date and the row of all-day
/// items. Every gesture reports where the finger is; this view turns that into raw minutes of the day and the shared
/// ViewModel decides what they mean.
struct CalendarDayView: View {

    // MARK: - Dependencies
    let state: CalendarState
    let viewModel: CalendarViewModel
    /// The new event a long press holds, which the view model publishes beside the shared state.
    let newEvent: CalendarNewEvent?
    /// Changes with each tap on Today, which overrides a day this view chose ahead of the shared state.
    let todayRequests: Int
    /// The paper behind the calendar, whose haze goes up and down with the shown day's timeline.
    let paper: PaperScroll

    // MARK: - State
    /// Where the shown day's timeline is, read by gestures and followed by the header's backdrop.
    @State var frames = CalendarDayFrames()
    /// The time every day of the pager is scrolled to, so a swipe to another day keeps it.
    @State var sharedScroll = CalendarSharedScroll()
    /// Where the selected block is, which its menu is placed by.
    @State var selectedFrame: CGRect?
    @State var menuSize = CGSize(width: 280, height: 44)
    /// The item being carried about the day, by the system's drag or by a sliding finger; where the finger is lives in
    /// `frames`, outside the view's state.
    @State var carry: CalendarCarry?
    /// The item that last lifted into a drag, which the drag coming over the day carries.
    @State var lifted: CalendarLift?
    /// The night held on the timeline, whose ends show handles; it is the day view's alone, as the server has no
    /// item to select.
    @State var selectedNight: String?
    /// The night a finger holds, from the hold until the finger lifts.
    @State var nightHold: CalendarNightHold?
    /// Where the part of the header a drag puts an item into the all-day row begins: the date line, under the week.
    @State var allDayZoneTop: CGFloat = 0
    /// Until when a tap on an item is no tap: the lift of a drag that ends where it began also lifts the finger.
    @State var tapsHeldBackUntil: Date?
    /// What the system's drag did over the day, waiting to be handled.
    @State var dropQueue = CalendarDropQueue()
    /// Where the carried block follows the finger to, read only by that block.
    @State var dragFollower = CalendarDragFollower()
    /// An item dropped from another window, once read from the drag.
    @State var droppedItem: CalendarDroppedItem?
    /// The item a drag carried out of the day, carried on should it come back.
    @State var reentry: CalendarReentry?
    /// The task a drag lifted out of its event, until it is dropped.
    @State var rowDrag: CalendarTaskRowFrame?
    /// Where the finger carrying that task is, read only by its preview.
    @State var rowCarry = CalendarRowCarry()
    /// How fast the day scrolls under a sliding finger, in points a second; zero when it does not.
    @State var autoScrollSpeed: CGFloat = 0
    /// Which side edge of the screen a held item is at: -1 the left, 1 the right, 0 neither.
    @State var sideEdge = 0
    /// Counts the moments a held item has rested at a side edge, each of which turns a day.
    @State var edgeMoments = 0
    /// The height of an hour the person pinched the timeline to, kept for the next time.
    @AppStorage("calendarHourHeight")
    var hourHeight = Double(CalendarGeometry.standardHourHeight)
    /// Counts the day changes that tick: a turn of the day pager, a tap on a day, or a day selected elsewhere.
    @State var dayTicks = 0
    /// The day this view already ticked for, whose arrival from the shared state then ticks no more.
    @State var tickedDay: String?
    /// Set while the week strip turns to another week, whose new day comes without a haptic.
    @State var isTurningWeek = false
    /// Where the fingers of a zoom are, in global coordinates, while one is under way.
    @State var pinchY: CGFloat?
    /// The day a turn or a tap just chose, shown at once until the shared state arrives at it.
    @State var chosenDay: String?
    /// The height of the glass header, which the timeline starts below and scrolls on under.
    @State var headerHeight: CGFloat = 0
    /// How far the day view sits below the top of the screen, under the status and navigation bars, and how tall it
    /// is: the paper the header shows is a screen tall, as the page's.
    /// How far the calendar lies below the top of the screen. The calendar measures it, because its place does not
    /// change as the day view moves in a change of zoom, while the day view's own place does, in every frame.
    @Environment(\.calendarTopBarsHeight)
    var topBarsHeight
    @State var dayHeight: CGFloat = 0
    @State var dayWidth: CGFloat = 0
    @Environment(\.calendarLayerVisibility)
    var visibility
    @Environment(\.calendarZoomStripShift)
    var zoomStripShift
    @Environment(\.calendarZoomMeasures)
    var zoomMeasures
    /// The item a tap is opening, drawn in its full colour for a moment before its sheet comes.
    @State var highlightedItemId: String?
    /// The night a tap is opening, drawn in its full colour for a moment before its sheet comes.
    @State var highlightedNight: String?
    /// Where the day view is on the screen, which turns the global places of the new event's finger into its own.
    @State var dayOrigin: CGPoint = .zero
    /// How many minutes below the new event's start the finger holds it.
    @State var newEventGrab: Int?
    /// Where the day pages are, which only the parts of the header that ride with them read, and how tall each day's
    /// all-day area is.
    @State var dayScroll = CalendarDayScroll()
    /// Where the all-day areas start in the header, below the strip and the date line.
    @State var allDayTop: CGFloat = 0

    // MARK: - Body
    var body: some View {
        ZStack(alignment: .top) {
            CalendarPager(
                current: shownDay,
                neighbour: { CalendarDates.shifted($0, by: $1) },
                // A carried item turns the day when it rests at a side edge, a day at a time; the pager does not scroll
                // under it, which the system's drag would otherwise do at the edge, many days at once.
                isEnabled: carry == nil && state.drag == nil && state.selectedItemId == nil && state.sleepDrag == nil
                    && nightHold == nil,
                settling: .day,
                onTurn: { steps in
                    let day = CalendarDates.shifted(shownDay, by: steps)
                    tick(for: day)
                    chosenDay = day
                    viewModel.navigate(.page(steps: steps))
                },
                onScroll: { [dayScroll] in dayScroll.update(leading: $0, trailing: $1, progress: $2) },
                page: { timeline(day: $0) }
            )
            .environment(\.calendarCarriedTaskRow, rowCarry.row)
            // A task held in its event lifts with the tap of a held item.
            .sensoryFeedback(.impact(weight: .medium), trigger: rowCarry.row?.key) { _, new in new != nil }
            .modifier(CalendarVerticalPinch(
                hourHeight: $hourHeight,
                pinchY: $pinchY,
                isActive: { [visibility] in visibility.isShown }
            ))
            // A night held on a day moves with the finger that holds it. Attached to the pager, a scroll view, rather
            // than to the night inside it, it never takes the touches of the scroll; and as it begins only once the
            // finger moves, it leaves a still finger to the system's lift of an event or a task.
            .simultaneousGesture(
                DragGesture(minimumDistance: 6, coordinateSpace: .calendarDay)
                    .onChanged { followNight($0) }
                    .onEnded { _ in letGoOfNight() }
            )
            .modifier(CalendarDayPart(role: .timeline))
            headerBackdrop
                .modifier(CalendarDayPart(role: .backdrop))
            header
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: { headerHeight = $0 })
                .modifier(CalendarDayPart(role: .header))
            rowDragPreview
            editMenu
        }
        // A new day ticks as moving a selected row to another place does in a note.
        .sensoryFeedback(.selection, trigger: dayTicks)
        .onChange(of: state.selectedDay) { old, new in
            // The chosen day is dropped when the shared state reaches it, or moves somewhere a turn towards it
            // would not pass through.
            if let chosen = chosenDay, new == chosen || !Self.lies(new, between: old, and: chosen) { chosenDay = nil }
            defer { isTurningWeek = false }
            if new == tickedDay || isTurningWeek || !visibility.isShown { return }
            tick(for: new)
        }
        .task(id: sideEdge) { await countEdgeMoments() }
        .task(id: highlightedItemId) { await openHighlighted() }
        .task(id: highlightedNight) { await openHighlightedNight() }
        .onChange(of: edgeMoments) {
            guard carry?.moved == true, sideEdge != 0 else { return }
            turnDay(sideEdge)
            sendMove()
        }
        .onChange(of: todayRequests) {
            chosenDay = nil
            // Today plays its own haptic where it is asked for; the day it brings does not tick again.
            if state.selectedDay != state.today { tickedDay = state.today }
        }
        .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { (dayHeight, dayWidth) = ($0.height, $0.width) })
        .onGeometryChange(for: CGPoint.self, of: { $0.frame(in: .global).origin }, action: { dayOrigin = $0 })
        .coordinateSpace(.calendarDay)
        // The new event lifts under the finger with the tap of a held item, and each quarter hour it moves to ticks.
        .sensoryFeedback(.impact(weight: .medium), trigger: holdsNewEvent) { _, held in held }
        .sensoryFeedback(.selection, trigger: newEvent?.startMinutes) { old, new in old != nil && new != nil }
        .modifier(CalendarScopeQuestion(state: state, viewModel: viewModel))
        // The items' frames are kept outside the view's state: they move in every frame of a scroll or a move of the
        // pages, which would otherwise draw the whole day again in each.
        .onPreferenceChange(CalendarEventFramesKey.self) { [frames] in frames.events = $0 }
        .onPreferenceChange(CalendarItemFramesKey.self) { [frames] in frames.items = $0 }
        .onPreferenceChange(CalendarTaskRowFramesKey.self) { [frames] in frames.taskRows = $0 }
        .onPreferenceChange(CalendarSelectedFrameKey.self) { selectedFrame = $0 }
        // The held item's movement is read here, on the view that stays while the day turns under the finger.
        #if os(iOS)
        // The drag of the day's items, as the system Calendar's: the card of the drag shows only away from the day.
        .background(CalendarDragSource(model: dragSourceModel))
        // A long press on an empty place holds a new event there.
        .background(CalendarNewEventSource(
            canBegin: { canHoldNewEvent(at: local($0)) },
            onHold: { holdNewEvent(at: local($0)) },
            onRelease: { releaseNewEvent(open: $0) }
        ))
        #endif
        // The whole calendar is where a drag of an item is taken, the all-day row in the header included.
        .onDrop(of: [.init(exportedAs: CalendarItemTransfer.typeIdentifier)], delegate: dropTarget)
        // What the system's drag did is handled by a view of its own, so the day is not drawn again for each report.
        .background(CalendarDropPump(queue: dropQueue) { handleDropEvents($0) })
        .onChange(of: droppedItem) { _, dropped in
            if let dropped { placeDropped(dropped) }
        }
        // A day turned or scrolled under the finger of a drag that rests: the item is placed on the day now there.
        .onChange(of: shownDay) {
            if carry?.moved == true { sendMove() }
        }
        .accessibilityIdentifier(CalendarIdentifiers.screen)
    }
}

// MARK: - Subviews
extension CalendarDayView {

    /// The coordinate space of the header, in which the all-day areas' top is measured.
    static var headerSpace: String { "calendarHeader" }

    /// The item that is selected on the shown day.
    var selectedItem: CalendarItem? {
        guard let id = state.selectedItemId else { return nil }
        return dayState(shownDay).items.first { $0.id == id }
    }

    /// The room the menu keeps from the header and from the bars at the bottom.
    static var menuInset: CGFloat { 4 }

    /// Whether `day` lies strictly between `start` and `end`, in either order.
    static func lies(_ day: String, between start: String, and end: String) -> Bool {
        min(start, end) < day && day < max(start, end)
    }

    /// The selected day as this view shows it: the one just chosen, ahead of the shared state.
    var shownDay: String { chosenDay ?? state.selectedDay }

    /// Plays the light haptic of a new day the moment the change is decided.
    func tick(for day: String) {
        tickedDay = day
        dayTicks += 1
    }

    /// The item a drag is carrying, wherever the window holds it.
    var heldItem: CalendarItem? {
        guard let held = state.drag else { return nil }
        return state.days.lazy.flatMap(\.items).first { $0.id == held.itemId }
    }

    func dayState(_ key: String) -> CalendarDayState {
        state.days.first { $0.date == key } ?? CalendarDayState(date: key)
    }

    /// The week strip, the date and the all-day items of the shown day, over `headerBackdrop`, which reaches up under
    /// the navigation bar. It changes to a new day at once, while the timeline below slides to it.
    var header: some View {
        VStack(spacing: 0) {
            CalendarWeekStrip(
                selectedDay: shownDay,
                today: state.today,
                onPick: { day in
                    tick(for: day)
                    chosenDay = day
                    viewModel.navigate(.show(zoom: .day, day: day))
                },
                onPage: { steps in
                    isTurningWeek = true
                    chosenDay = CalendarDates.shifted(shownDay, by: steps)
                    viewModel.navigate(.page(steps: steps))
                }
            )
            .measuresZoomFrame(if: true) { zoomMeasures?.dayStrip = $0.offsetBy(dx: 0, dy: -zoomStripShift) }
            .scaleEffect(x: zoomStripShift == 0 ? 1 : CalendarWeekStrip.widening(in: dayWidth), y: 1)
            .padding(.top, 4)
            .padding(.bottom, 6)
            headerDivider
            // The title rides with the day's page.
            CalendarDayTitle(day: shownDay, scroll: dayScroll)
                .padding(.vertical, 8)
                .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .calendarDay).minY }, action: {
                    allDayZoneTop = $0
                })
            // Each day's all-day area rides with its page and ends the header: below it is the timeline itself.
            CalendarAllDayPages(day: shownDay, scroll: dayScroll) { key in
                CalendarAllDayRow(
                    items: allDayItems(key),
                    selectedItemId: state.selectedItemId,
                    highlightedItemId: highlightedItemId,
                    drag: state.drag,
                    handlers: handlers(day: key)
                )
            }
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .named(Self.headerSpace)).minY }, action: {
                allDayTop = $0
            })
        }
        .coordinateSpace(.named(Self.headerSpace))
        .measuresZoomFrame(if: true) { zoomMeasures?.dayHeader = $0.offsetBy(dx: 0, dy: -zoomStripShift) }
        // The header keeps its shape at the largest text sizes, as the system Calendar's: a week still fits a line.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        // In a change to or from a month, the header rides on the month's row of the selected day, the strip as wide.
        .offset(y: zoomStripShift)
    }

    /// A line of the header, half a point thick (one and a half pixels on a three-times screen), a little stronger
    /// than a system divider so it reads over the coloured backdrop.
    var headerDivider: some View {
        Rectangle()
            .fill(.separator)
            .frame(height: 0.5)
    }

    /// The items without a time, and the item that is held over the all-day row.
    func allDayItems(_ key: String) -> [CalendarItem] {
        let day = dayState(key)
        var items = day.items.filter { $0.allDay || $0.startMinutes == nil }
        if let drag = state.drag, drag.allDay, let held = day.items.first(where: { $0.id == drag.itemId }),
            !items.contains(where: { $0.id == held.id }) {
            items.append(held)
        }
        return items
    }

    func timeline(day key: String) -> some View {
        CalendarZoomableTimeline(
            hourHeight: hourHeight,
            pinchY: pinchY,
            startId: CalendarGeometry.hourId(startHour(day: key), day: key),
            // Each day's timeline starts below its own all-day area. It is measured from where the areas start, which
            // stays put as the shown day changes, so no timeline moves while the header takes the new day's height.
            topInset: allDayTop + dayScroll.allDayHeight(of: key),
            // Today brings today's timeline back to the current time.
            startRequests: key == state.today ? todayRequests : 0,
            // Only the shown day's timeline moves the haze; the pages beside it are laid out but not looked at.
            paper: key == shownDay ? paper : nil,
            // Only the shown day scrolls under a held item.
            autoScroll: key == shownDay ? CalendarAutoScroll(
                speed: autoScrollSpeed,
                onStep: { moveCarry(to: carryLocation) },
                isHolding: carry?.isSystemDrag == false || state.sleepDrag != nil || nightHold != nil
            ) : .none,
            sharedScroll: sharedScroll
        ) { geometry in
            CalendarTimelineView(
                day: dayState(key),
                geometry: geometry,
                selectedItemId: state.selectedItemId,
                highlightedItemId: highlightedItemId,
                zoomable: key == shownDay,
                newEvent: newEvent,
                drag: state.drag,
                dragFollower: dragFollower,
                heldItem: heldItem,
                handlers: handlers(day: key),
                onResize: resize,
                onResizeEnd: { viewModel.gesture(.endDrag(commit: true)) },
                selectedNight: selectedNight,
                highlightedNight: highlightedNight,
                sleepDrag: state.sleepDrag,
                sleepHandlers: sleepHandlers,
                onPaste: state.clipboard == nil ? nil : { location in
                    viewModel.edit(.paste(day: key, rawStart: minutes(at: location.y), allDay: false))
                },
                onHoldEmpty: holdEmptyOnMac(day: key),
                onTapBackground: {
                    selectedNight = nil
                    viewModel.gesture(.tapBackground)
                }
            )
            // Several pages are laid out at once; only the selected day's page measures the timeline.
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .calendarDay) }, action: { frame in
                if key == shownDay { frames.update(content: frame) }
            })
        }
        .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .calendarDay) }, action: { frame in
            if key == shownDay { frames.viewport = frame }
        })
    }
}
