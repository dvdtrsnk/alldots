import AppKit
import CoreKit
@testable import MacCalendar
import XCTest

/// What the hour grid makes of the pointer and the fingers: a week of 100-point days, tall enough for all its hours.
@MainActor
final class CalendarTimelineTests: XCTestCase {

    // MARK: - Properties
    private let monday = CalDay(year: 2026, month: 12, day: 21)
    private let actions = SpyGridActions()
    private lazy var view = CalendarTimelineView(span: 7, first: monday)
    private lazy var window = NSWindow(
        contentRect: CGRect(x: 0, y: 0, width: 758, height: 1400), styleMask: .borderless, backing: .buffered,
        defer: true
    )

    // MARK: - Hours
    func testTheHoursKeepTheirWholeWidthWhenTheSystemsScrollBarsTakeSpace() {
        show([])
        view.scroll.scrollerStyle = .legacy
        view.scroll.tile()
        XCTAssertEqual(view.scroll.contentView.frame.width, view.bounds.width)
    }

    // MARK: - Moving
    func testAMovedEventKeepsWhereItWasTaken() {
        let event = item("a", from: 600, to: 660)
        show([event])
        drag(.item(event, edge: nil), to: point(day: 2, 630), grabbedMinutes: 20)
        XCTAssertEqual(actions.gestures, [.dragToDay(itemId: "a", day: (monday + 2).key, rawStart: 610)])
        release(.item(event, edge: nil), at: point(day: 2, 630))
        XCTAssertEqual(actions.ends, [true])
    }

    func testAnEventHeldByItsPartAfterMidnightStartsOnTheDayBefore() {
        let party = item("party", from: 1380, to: 120, lastDay: 1)
        show([party])
        // Taken at 1:00 of its second day, which is two hours after its start, and moved half an hour up and an hour
        // down, which is midnight.
        for minutes in [30, 120] {
            drag(.item(party, edge: nil), to: point(day: 1, minutes), grabbedMinutes: 60 - 1380, grabbedDays: 1)
        }
        XCTAssertEqual(actions.gestures, [
            .dragToDay(itemId: "party", day: monday.key, rawStart: 1350),
            .dragToDay(itemId: "party", day: (monday + 1).key, rawStart: 0)
        ])
    }

    func testAnEdgeMovesOnlyThatEnd() {
        let event = item("a", from: 600, to: 660)
        show([event])
        drag(.item(event, edge: .end), to: point(day: 0, 700))
        XCTAssertEqual(actions.gestures, [
            .dragEdge(itemId: "a", edge: .end, day: monday.key, rawMinutes: 700)
        ])
    }

    func testAnItemGoesIntoTheAllDayRowAndOutOfIt() {
        let event = item("timed", from: 600, to: 660)
        let trip = allDay("trip")
        show([event, trip])
        drag(.item(event, edge: nil), to: strip(day: 3))
        drag(.item(trip, edge: nil), to: point(day: 3, 615))
        drag(.item(trip, edge: nil), to: strip(day: 4), grabbedDays: 1)
        XCTAssertEqual(actions.gestures, [
            .dragMove(
                itemId: "timed", day: (monday + 3).key, rawStart: 0, overAllDayRow: true, overEventId: nil
            ),
            .dragMove(
                itemId: "trip", day: (monday + 3).key, rawStart: 600, overAllDayRow: false, overEventId: nil
            ),
            .dragToDay(itemId: "trip", day: (monday + 3).key, rawStart: nil)
        ])
    }

    func testACopyIsMadeWhereItIsDroppedAndTheOriginalStays() {
        let event = item("a", from: 600, to: 660)
        show([event], drag: CalendarDrag(
            itemId: "a", date: (monday + 1).key, allDay: false, startMinutes: 720, endMinutes: 780, intoEventId: nil,
            committing: false
        ))
        var press = press(.item(event, edge: nil))
        press.isCopying = true
        view.drop(press, at: point(day: 1, 720))
        XCTAssertEqual(actions.ends, [false])
        XCTAssertEqual(actions.copies, ["a \((monday + 1).key) 720 false"])
    }

    func testAnItemOfSomeoneElseStays() {
        let event = item("a", from: 600, to: 660, isEditable: false)
        show([event])
        drag(.item(event, edge: nil), to: point(day: 2, 630))
        release(.item(event, edge: nil), at: point(day: 2, 630))
        XCTAssertEqual(actions.gestures, [])
        XCTAssertEqual(actions.ends, [])
    }

    // MARK: - Tasks of events
    func testOnlyAViewerOfAnEventWithoutALockClicksNoRing() {
        let cases: [(spaceId: String?, editable: Bool, lock: EventLock?, onlyReads: Bool)] = [
            (nil, false, nil, false), ("s", true, nil, false), ("s", false, nil, true),
            ("s", false, .readOnlyCalendar, false)
        ]
        for (spaceId, editable, lock, onlyReads) in cases {
            let event = CalendarItem(
                id: "a", kind: .event, title: "a", color: "#007AFF", date: monday.key, allDay: false,
                editable: editable, spaceId: spaceId, calendarLock: lock
            )
            XCTAssertEqual(event.onlyReads, onlyReads, "\(event)")
        }
    }

    func testATaskGoesIntoTheEventItIsHeldOverAndOutOfItsOwn() {
        let task = item("task", from: 900, to: 930, kind: .task)
        let host = item("host", from: 600, to: 720)
        let other = item("other", from: 600, to: 720, day: 2)
        let row = CalendarEventTask(id: "row", title: "Pack", state: .open, note: nil)
        show([task, host, other])
        drag(.item(task, edge: nil), to: point(day: 0, 660))
        release(.taskRow(row, host: host), at: point(day: 0, 660))
        release(.taskRow(row, host: host), at: point(day: 2, 660))
        release(.taskRow(row, host: host), at: point(day: 3, 800))
        XCTAssertEqual(actions.gestures, [
            .dragMove(
                itemId: "task", day: monday.key, rawStart: 660, overAllDayRow: false, overEventId: "host"
            ),
            .moveToEvent(itemId: "row", eventId: "other"),
            .pullFromEvent(itemId: "row", day: (monday + 3).key, rawStart: 800, overAllDayRow: false)
        ])
    }

    func testATaskCarriedToTheEndOfTheDayStaysInIt() throws {
        let host = item("host", from: 600, to: 720)
        show([host])
        let row = CalendarEventTask(id: "row", title: "Pack", state: .open, note: nil)
        drag(.taskRow(row, host: host), to: point(day: 1, 1440))
        let draft = try XCTUnwrap(actions.drafts.last ?? nil)
        XCTAssertEqual([draft.start, draft.end], [1410, 1440])
        XCTAssertEqual(draft.title, "Pack")
    }

    // MARK: - Drawing
    func testADrawnEventCoversWhatThePointerPassedAndNeverLeavesItsDay() {
        show([])
        let cases: [(from: Int, to: Int, drawn: ClosedRange<Int>)] = [
            (600, 700, 600...705), (600, 545, 540...600), (600, 600, 600...615), (1440, 1440, 1425...1440),
            (1430, 1440, 1425...1440), (1440, 1380, 1380...1440)
        ]
        for one in cases {
            drag(.empty(minutes: one.from), to: point(day: 0, one.to))
            XCTAssertEqual(actions.drafts.last, CalendarDraft(
                day: monday, endDay: monday, start: one.drawn.lowerBound, end: one.drawn.upperBound
            ), "\(one)")
        }
        release(.empty(minutes: 600), at: point(day: 0, 700))
        XCTAssertEqual(actions.openedDrafts, 1)
    }

    func testAnEventDrawnAcrossDaysLastsAllOfThem() {
        show([])
        let whole = CalendarDraft(day: monday, endDay: monday + 2, allDay: true, hasTimes: false)
        drag(.empty(minutes: 600), to: point(day: 2, 700))
        drag(.emptyStrip, to: strip(day: 2))
        XCTAssertEqual(actions.drafts, [whole, whole])
    }

    // MARK: - All-day row
    func testTheRowOpensToAllOfItsItemsWithoutTheMouse() throws {
        show((0..<9).map { allDay("day \($0)") })
        let low = view.stripHeight
        let arrow = try XCTUnwrap(view.chrome.accessibilityChildren()?.first as? CalendarElement)
        let closed = arrow.accessibilityLabel()
        XCTAssertTrue(arrow.accessibilityPerformPress())
        XCTAssertGreaterThan(view.stripHeight, low)
        XCTAssertFalse(view.chrome.hidesItems)
        let opened = try XCTUnwrap(view.chrome.accessibilityChildren()?.first as? CalendarElement)
        XCTAssertNotEqual(opened.accessibilityLabel(), closed)
        view.toggleStrip()
        XCTAssertEqual(view.stripHeight, low)
        XCTAssertEqual(actions.expansions, [true, false])
    }

    func testAnItemHiddenInTheRowIsScrolledIntoView() {
        show((0..<9).map { allDay("day \($0)") })
        view.reveal("day 8", on: monday)
        XCTAssertEqual(view.stripOffset, view.stripContentHeight - view.stripHeight, accuracy: 3)
        view.reveal("day 0", on: monday)
        XCTAssertEqual(view.stripOffset, 0, accuracy: 1)
    }

    // MARK: - Sleep
    func testANightOpensWithoutTheMouse() throws {
        show([], evening: sleep(monday.key, from: 1350, to: 1440))
        let day = try XCTUnwrap(view.days[monday])
        let element = try XCTUnwrap(day.accessibilityChildren()?.first as? CalendarElement)
        XCTAssertFalse(element.accessibilityLabel()?.isEmpty ?? true)
        XCTAssertTrue(element.accessibilityPerformPress())
        XCTAssertEqual(actions.nights, [monday.key])
    }

    func testTheSleepOfADayFollowsTheNightThatIsDragged() {
        let evening = sleep(monday.key, from: 1350, to: 1440, prep: 1320)
        let morning = sleep((monday + -1).key, from: 0, to: 420)
        let day = CalendarDayState(date: monday.key, items: [], sleepEvening: evening, sleepMorning: morning)
        let rest: [CalendarSleepPart] = [
            .band(evening, 1350...1440, isEvening: true), .reminder(evening, minutes: 1320),
            .band(morning, 0...420, isEvening: false)
        ]
        XCTAssertEqual(day.sleepParts(dragging: nil), rest)
        let later = sleep(monday.key, from: 1410, to: 1440)
        let shorter = sleep((monday + -1).key, from: 0, to: 300)
        XCTAssertEqual(day.sleepParts(dragging: CalendarSleepDrag(
            night: monday.key, bedMinutes: 1410, wakeMinutes: 420, committing: false, evening: later,
            morningDay: (monday + 1).key
        )), [.band(later, 1410...1440, isEvening: true), rest[2]])
        XCTAssertEqual(day.sleepParts(dragging: CalendarSleepDrag(
            night: (monday + -1).key, bedMinutes: 1350, wakeMinutes: 300, committing: false, morning: shorter,
            morningDay: monday.key
        )), [rest[0], rest[1], .band(shorter, 0...300, isEvening: false)])
        // A night that now begins after midnight leaves the evening empty.
        XCTAssertEqual(day.sleepParts(dragging: CalendarSleepDrag(
            night: monday.key, bedMinutes: 30, wakeMinutes: 420, committing: false, morningDay: (monday + 1).key
        )), [rest[2]])
    }

    // MARK: - Fingers
    func testTheMomentumAfterASwipeDoesNotStopTheDaysBetweenTwoWeeks() throws {
        show([])
        try swipe(across: -60, steps: 6)
        XCTAssertEqual(view.target, monday + 7)
        for _ in 0..<3 { view.scrollWheel(with: try scroll(across: -40, momentum: 2)) }
        XCTAssertTrue(view.motion != nil || view.position == CGFloat((monday + 7).number))
        XCTAssertEqual(view.target, monday + 7)
        XCTAssertEqual(actions.arrivals.last, monday + 7)
    }

    func testAMovementUpAndDownNeverTurnsTheDays() throws {
        show([])
        view.scrollWheel(with: try scroll(along: -5, phase: 1))
        for _ in 0..<4 { view.scrollWheel(with: try scroll(across: -8, along: -30, phase: 2)) }
        view.scrollWheel(with: try scroll(phase: 4))
        XCTAssertEqual(view.gesture.axis, .hours)
        XCTAssertEqual(view.position, CGFloat(monday.number))
    }
}

// MARK: - Helpers
private extension CalendarTimelineTests {

    func item(
        _ id: String, from start: Int, to end: Int, day: Int = 0, lastDay: Int? = nil,
        kind: CalendarItemKind = .event, isEditable: Bool = true
    ) -> CalendarItem {
        CalendarItem(
            id: id, kind: kind, title: id, color: "#007AFF", date: (monday + day).key,
            endDate: lastDay.map { (monday + $0).key }, allDay: false, startMinutes: start, endMinutes: end,
            hasEnd: true, editable: isEditable, timeFrom: start, timeTo: end
        )
    }

    func allDay(_ id: String) -> CalendarItem {
        CalendarItem(
            id: id, kind: .event, title: id, color: "#007AFF", date: monday.key, allDay: true, startMinutes: nil,
            endMinutes: nil, editable: true
        )
    }

    func sleep(_ night: String, from start: Int, to end: Int, prep: Int? = nil) -> CalendarSleep {
        CalendarSleep(
            night: night, bedMinutes: 1350, wakeMinutes: 420, alarm: false, changed: false, prepMinutes: prep,
            fromMinutes: start, toMinutes: end
        )
    }

    /// Shows the week with `items` on the days they cover.
    func show(_ items: [CalendarItem], evening: CalendarSleep? = nil, drag: CalendarDrag? = nil) {
        for offset in 0..<7 {
            let day = monday + offset
            actions.days[day] = CalendarDayState(
                date: day.key,
                items: items.filter { ($0.firstDay ?? day) <= day && day <= ($0.lastDay ?? $0.firstDay ?? day) },
                sleepEvening: offset == 0 ? evening : nil
            )
        }
        view.actions = actions
        window.isReleasedWhenClosed = false
        window.contentView = view
        view.frame = CGRect(x: 0, y: 0, width: 758, height: 1400)
        var input = CalendarTimelineView.Input()
        input.version = 1
        input.today = monday
        input.drag = drag
        view.show(input)
        view.layout()
        view.scrollHours(to: 0)
    }

    func point(day: Int, _ minutes: Int) -> CGPoint {
        let time = view.convert(CGPoint(x: 0, y: view.metrics.y(minutes)), from: view.document)
        return CGPoint(x: TimelineMetrics.gutter + CGFloat(day) * 100 + 50, y: time.y)
    }

    func strip(day: Int) -> CGPoint { CGPoint(x: point(day: day, 0).x, y: view.stripClip.frame.midY) }

    func press(
        _ what: TimelinePress.What, grabbedMinutes: Int = 0, grabbedDays: Int = 0
    ) -> TimelinePress {
        TimelinePress(
            what: what, start: point(day: 0, 600), day: monday, minutes: 600, grabbedMinutes: grabbedMinutes,
            grabbedDays: grabbedDays, isDragging: true
        )
    }

    func drag(_ what: TimelinePress.What, to point: CGPoint, grabbedMinutes: Int = 0, grabbedDays: Int = 0) {
        view.press = press(what, grabbedMinutes: grabbedMinutes, grabbedDays: grabbedDays)
        view.follow(point)
        view.press = nil
    }

    func release(_ what: TimelinePress.What, at point: CGPoint) { view.drop(press(what), at: point) }

    /// One movement of two fingers sideways, lifted at its end.
    func swipe(across: Int32, steps: Int) throws {
        view.scrollWheel(with: try scroll(across: across, phase: 1))
        for _ in 0..<steps { view.scrollWheel(with: try scroll(across: across, phase: 2)) }
        view.scrollWheel(with: try scroll(phase: 4))
    }

    /// A trackpad event; the phases are 1 as it begins, 2 as it goes on and 4 as the fingers are lifted.
    func scroll(across: Int32 = 0, along: Int32 = 0, phase: Int64 = 0, momentum: Int64 = 0) throws -> NSEvent {
        let event = try XCTUnwrap(CGEvent(
            scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: along, wheel2: across, wheel3: 0
        ))
        event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
        event.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
        event.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentum)
        return try XCTUnwrap(NSEvent(cgEvent: event))
    }
}
