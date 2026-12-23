import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarDraftTests: XCTestCase {

    private let day = CalDay(year: 2026, month: 12, day: 22)

    func testAMovedStartTakesTheEndAlongPastMidnight() {
        var draft = CalendarDraft(day: day, endDay: day, start: 600, end: 720)
        draft.moveStart(to: day + 1, 23 * 60)
        XCTAssertEqual([draft.day, draft.endDay], [day + 1, day + 2])
        XCTAssertEqual([draft.start, draft.end], [23 * 60, 60])
    }

    func testAnEndIsNeverBeforeItsStartAndMidnightClosesTheDay() {
        var draft = CalendarDraft(day: day, endDay: day, start: 600, end: 720)
        draft.moveEnd(to: day, 300)
        XCTAssertEqual(draft.end, 615)
        draft.moveEnd(to: day + 1, 0)
        XCTAssertEqual(draft.endDay, day)
        XCTAssertEqual(draft.end, CalendarFormats.minutesPerDay)
    }

    func testAnotherEndDayOfAnEventThatEndsAtMidnightIsTheOneTheFieldShows() {
        var draft = CalendarDraft(day: day, endDay: day, start: 1380, end: 1440)
        XCTAssertEqual(draft.shownEndDay, day + 1)
        draft.moveEndDay(to: day + 2)
        XCTAssertEqual(draft.shownEndDay, day + 2)
        XCTAssertEqual(draft.endDay, day + 1)
        XCTAssertEqual(draft.end, 1440)
        draft = CalendarDraft(day: day, endDay: day, start: 600, end: 660)
        draft.moveEndDay(to: day + 1)
        XCTAssertEqual([draft.endDay, draft.shownEndDay], [day + 1, day + 1])
        XCTAssertEqual(draft.end, 660)
    }

    func testAnEventThroughMidnightCoversPartsOfBothDays() {
        let range = { CalendarItem.range(from: self.day, 1140, to: self.day + 1, 90, on: $0) }
        XCTAssertEqual(range(day), 1140...1440)
        XCTAssertEqual(range(day + 1), 0...90)
        XCTAssertNil(range(day + 2))
    }

    func testTheHourGridMapsPlacesToMinutesAndBack() {
        let metrics = TimelineMetrics(hourHeight: 48)
        XCTAssertEqual(metrics.minutes(at: metrics.y(615)), 615)
        XCTAssertEqual(metrics.minutes(at: -100), 0)
        XCTAssertEqual(metrics.minutes(at: 9_999), CalendarFormats.minutesPerDay)
        XCTAssertEqual(TimelineMetrics.snapped(608), 615)
    }

    func testAMovedEventIsDrawnToItsOwnEndAndNotToTheOneWorkedOutBefore() {
        let item = { (endDate: String?) in
            CalendarItem(
                id: "a", kind: .event, title: "a", color: "", date: self.day.key, endDate: endDate, allDay: false,
                startMinutes: 1065, endMinutes: 1080, hasEnd: true, timeFrom: 1065, timeTo: 1170
            )
        }
        XCTAssertEqual(item(nil).drawnRange, 1065...1170)
        XCTAssertEqual(item((day + 1).key).drawnRange, 1065...1080)
    }
}
