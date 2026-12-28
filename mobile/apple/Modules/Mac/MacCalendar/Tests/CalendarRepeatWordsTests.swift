import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarRepeatWordsTests: XCTestCase {

    // MARK: - Presets
    func testARuleThatSaysNoMoreThanAPresetReadsLikeIt() {
        let same: [(TaskRepeat, RepeatRule)] = [
            (.daily, RepeatRule(frequency: .daily)),
            (.weekdays, RepeatRule(frequency: .weekly, weekdays: [5, 3, 1, 2, 4])),
            (.weekly, RepeatRule(frequency: .weekly)),
            (.monthly, RepeatRule(frequency: .monthly)),
            (.yearly, RepeatRule(frequency: .yearly))
        ]
        for (preset, rule) in same {
            XCTAssertEqual(CalendarRepeatWords.title(rule), CalendarRepeatWords.title(preset, rule: nil), "\(preset)")
        }
        XCTAssertEqual(Set(same.map { CalendarRepeatWords.title($0.1) }).count, same.count)
    }

    func testACustomRepeatReadsByItsRuleOnceThereIsOne() {
        let rule = RepeatRule(frequency: .daily, interval: 3)
        XCTAssertEqual(CalendarRepeatWords.title(.custom, rule: rule), CalendarRepeatWords.title(rule))
        XCTAssertNotEqual(CalendarRepeatWords.title(.custom, rule: nil), CalendarRepeatWords.title(rule))
    }

    // MARK: - Days
    func testTheDaysOfAWeekFollowInTheirOrder() {
        let days = [1, 3].map(CalendarFormats.weekday).joined(separator: ", ")
        let everyWeek = CalendarRepeatWords.title(RepeatRule(frequency: .weekly))
        XCTAssertEqual(
            CalendarRepeatWords.title(RepeatRule(frequency: .weekly, weekdays: [3, 1])), "\(everyWeek) (\(days))"
        )
    }

    func testWorkdaysOfEverySecondWeekAreNotEveryWorkday() {
        let title = CalendarRepeatWords.title(RepeatRule(frequency: .weekly, interval: 2, weekdays: [1, 2, 3, 4, 5]))
        XCTAssertTrue(title.contains("2") && title.contains(CalendarFormats.weekday(5)), title)
    }

    func testTheDaysOfAMonthAreNamedOnlyWhereTheRuleCountsByThem() {
        let everyMonth = CalendarRepeatWords.title(RepeatRule(frequency: .monthly))
        let days = [5, 20].map { CalendarRepeatWords.monthDay($0) }.joined(separator: ", ")
        XCTAssertEqual(
            CalendarRepeatWords.title(RepeatRule(frequency: .monthly, monthDays: [20, 5])), "\(everyMonth) (\(days))"
        )
        let lastDay = CalendarRepeatWords.title(RepeatRule(frequency: .monthly, monthDays: [-1]))
        XCTAssertFalse(lastDay == everyMonth || lastDay.contains("-1"), lastDay)
        XCTAssertEqual(
            CalendarRepeatWords.title(RepeatRule(frequency: .monthly, monthPattern: .workday, monthDays: [5])),
            everyMonth
        )
    }

    func testTheDaysOfAMonthReadAsTheLanguageWritesThemAndTheLastOneComesLast() {
        XCTAssertEqual(CalendarRepeatWords.monthDay(15, locale: Locale(identifier: "en_US")), "15th")
        XCTAssertEqual(CalendarRepeatWords.monthDay(15, locale: Locale(identifier: "cs_CZ")), "15.")
        let title = CalendarRepeatWords.title(RepeatRule(frequency: .monthly, monthDays: [-1, 15]))
        let days = [15, -1].map { CalendarRepeatWords.monthDay($0) }.joined(separator: ", ")
        XCTAssertTrue(title.hasSuffix("(\(days))"), title)
    }

    func testAListOfDatesSaysHowManyThereAre() {
        let title = CalendarRepeatWords.title(
            RepeatRule(frequency: .dates, dates: ["2026-12-23", "2027-01-02", "2027-02-03", "2027-03-04"])
        )
        XCTAssertTrue(title.contains("4"), title)
    }
}
