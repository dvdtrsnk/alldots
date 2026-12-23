import CoreKit
import XCTest

@testable import MacTasks

final class RepeatRuleFormattingTests: XCTestCase {

    // MARK: - Properties
    private let calendar = Calendar(identifier: .gregorian)
    private let czech = Locale(identifier: "cs_CZ")
    private let american = Locale(identifier: "en_US")

    // MARK: - Labels
    func testTheIntervalStepperNamesOnlyHowOften() {
        XCTAssertEqual(RepeatRuleFormatting.interval(RepeatRule(frequency: .daily)), "Every day")
        XCTAssertEqual(RepeatRuleFormatting.interval(RepeatRule(frequency: .weekly)), "Every week")
        XCTAssertEqual(RepeatRuleFormatting.interval(RepeatRule(frequency: .monthly)), "Every month")
        XCTAssertEqual(RepeatRuleFormatting.interval(RepeatRule(frequency: .yearly, month: 1, day: 1)), "Every year")
        XCTAssertEqual(RepeatRuleFormatting.interval(RepeatRule(frequency: .weekly, interval: 2)), "Every 2 weeks")
    }

    func testARuleWithoutItsDaysYetHasNoEmptyBrackets() {
        XCTAssertEqual(title(RepeatRule(frequency: .weekly)), "Weekly")
        XCTAssertEqual(title(RepeatRule(frequency: .monthly, monthPattern: .days)), "Monthly")
        XCTAssertEqual(title(RepeatRule(frequency: .weekly, weekdays: [1, 5])), "Weekly (Mon, Fri)")
        XCTAssertEqual(title(RepeatRule(frequency: .dates)), "Specific dates")
        XCTAssertEqual(title(RepeatRule(frequency: .dates, dates: ["2026-12-10"])), "On 1 specific date")
    }

    func testAPresetNamesTheDayItKeeps() {
        let saturdays = RepeatRule(frequency: .weekly, weekdays: [6])
        XCTAssertEqual(preset(.weekly, saturdays), "Every week (Saturday)")
        XCTAssertEqual(preset(.daily, RepeatRule(frequency: .daily)), "Every day")
        // A rule of another frequency, still the one before a preset change is saved, adds nothing.
        XCTAssertEqual(preset(.monthly, saturdays), "Every month")
        XCTAssertEqual(preset(.weekly, nil), "Every week")
    }

    func testAYearlyWeekdayReadsWithItsMonth() {
        let thanksgiving = RepeatRule(frequency: .yearly, ordinal: 4, weekday: 4, month: 11)
        XCTAssertEqual(title(thanksgiving), "Yearly (fourth Thursday of November)")
        let june = RepeatRule(frequency: .yearly, ordinal: -1, weekday: 1, month: 6)
        XCTAssertEqual(title(june), "Yearly (last Monday of June)")
    }

    func testCzechPutsTheMonthOfAYearlyWeekdayAfterVInTheLocative() throws {
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        let czechBundle = try XCTUnwrap(Bundle(path: path))
        let phrases = (1...12).map {
            czechBundle.localizedString(forKey: "repeat.rule.yearWeekday.\($0) %@", value: nil, table: nil)
        }
        XCTAssertEqual(phrases, [
            "%@ v lednu", "%@ v únoru", "%@ v březnu", "%@ v dubnu", "%@ v květnu", "%@ v červnu",
            "%@ v červenci", "%@ v srpnu", "%@ v září", "%@ v říjnu", "%@ v listopadu", "%@ v prosinci"
        ])
    }

    func testATaskRowKeepsTheCapitalsOfNamesInItsRepeat() {
        let row = TaskRow(
            id: "t", title: "A", date: "2026-12-05", repeats: .custom,
            repeatRule: RepeatRule(frequency: .monthly, monthPattern: .weekday, ordinal: 5, weekday: 1)
        )
        let line = WorkFormatting.repeatText(for: row, calendar: calendar, locale: american)
        XCTAssertEqual(line, "↻ monthly (fifth Monday)")
    }

    // MARK: - Preview
    func testAFixedRuleStartsOnItsFirstOwnDayOnOrAfterTheTasksDay() {
        let workdays = RepeatRule(frequency: .weekly, weekdays: [1, 2, 3, 4, 5])
        XCTAssertEqual(RepeatRulePreview.days(workdays, from: "2026-12-05", limit: 2), ["2026-12-07", "2026-12-08"])
        let fifteenth = RepeatRule(frequency: .monthly, monthDays: [15])
        XCTAssertEqual(RepeatRulePreview.days(fifteenth, from: "2026-12-05", limit: 2), ["2026-12-15", "2027-01-15"])
        let daily = RepeatRule(frequency: .daily)
        XCTAssertEqual(RepeatRulePreview.days(daily, from: "2026-12-05", limit: 2), ["2026-12-05", "2026-12-06"])
    }

    func testAFloatingRuleSkippingWeekendsStartsOnTheMondayAfterAWeekendDay() {
        let rule = RepeatRule(frequency: .daily, afterCompletion: true, skipWeekends: true)
        XCTAssertEqual(
            RepeatRulePreview.days(rule, from: "2026-12-05", limit: 3),
            ["2026-12-07", "2026-12-08", "2026-12-09"]
        )
        XCTAssertEqual(
            RepeatRulePreview.days(rule, from: "2026-12-11", limit: 2),
            ["2026-12-11", "2026-12-14"]
        )
    }

    func testThePreviewEndsWithTheSeries() {
        let rule = RepeatRule(frequency: .weekly, weekdays: [6], until: "2026-12-13")
        XCTAssertEqual(RepeatRulePreview.days(rule, from: "2026-12-12"), ["2026-12-12"])
        let dates = RepeatRule(frequency: .dates, dates: ["2026-12-10", "2026-12-31"])
        XCTAssertEqual(RepeatRulePreview.days(dates, from: "2026-12-31"), ["2026-12-31"])
    }

    func testThePreviewKnowsEveryPatternOfAMonth() {
        let cases: [(RepeatRule, [String])] = [
            (RepeatRule(frequency: .monthly, monthDays: [-1]), ["2027-01-31", "2027-02-28"]),
            (RepeatRule(frequency: .monthly, monthPattern: .weekday, ordinal: 2, weekday: 3),
             ["2027-01-13", "2027-02-10"]),
            (RepeatRule(frequency: .monthly, monthPattern: .weekday, ordinal: -1, weekday: 5),
             ["2027-01-29", "2027-02-26"]),
            (RepeatRule(frequency: .monthly, monthPattern: .workday, ordinal: 1), ["2027-01-01", "2027-02-01"]),
            (RepeatRule(frequency: .monthly, monthPattern: .workday, ordinal: -1), ["2027-01-29", "2027-02-26"])
        ]
        for (rule, expected) in cases {
            XCTAssertEqual(RepeatRulePreview.days(rule, from: "2027-01-01", limit: 2), expected, "\(rule)")
        }
    }

    func testThePreviewOfAYearlyRuleKeepsToItsMonthAndInterval() {
        let day = RepeatRule(frequency: .yearly, interval: 2, month: 3, day: 8)
        XCTAssertEqual(RepeatRulePreview.days(day, from: "2027-01-01", limit: 2), ["2027-03-08", "2029-03-08"])
        let weekday = RepeatRule(frequency: .yearly, ordinal: 1, weekday: 1, month: 3)
        XCTAssertEqual(RepeatRulePreview.days(weekday, from: "2027-01-01", limit: 2), ["2027-03-01", "2028-03-06"])
    }

    func testThePreviewStopsAfterTheCountAndSkipsWeekends() {
        let twice = RepeatRule(frequency: .daily, skipWeekends: true, count: 2)
        XCTAssertEqual(RepeatRulePreview.days(twice, from: "2027-01-01"), ["2027-01-01", "2027-01-04"])
        let floating = RepeatRule(frequency: .weekly, interval: 2, afterCompletion: true, count: 2)
        XCTAssertEqual(RepeatRulePreview.days(floating, from: "2027-01-01"), ["2027-01-01", "2027-01-15"])
    }

    func testADayInAnotherYearNamesItsYear() {
        let label = WorkFormatting.longDayLabel("2027-01-05", today: "2026-12-05", calendar: calendar, locale: czech)
        XCTAssertTrue(label.contains("2027"), label)
        let sameYear = WorkFormatting.longDayLabel("2026-12-24", today: "2026-12-05", calendar: calendar, locale: czech)
        XCTAssertFalse(sameYear.contains("2026"), sameYear)
    }
}

// MARK: - Helpers
private extension RepeatRuleFormattingTests {

    func title(_ rule: RepeatRule) -> String {
        RepeatRuleFormatting.title(rule, calendar: calendar, locale: american)
    }

    func preset(_ repeats: TaskRepeat, _ rule: RepeatRule?) -> String {
        RepeatRuleFormatting.title(repeats, rule: rule, calendar: calendar, locale: american)
    }
}
