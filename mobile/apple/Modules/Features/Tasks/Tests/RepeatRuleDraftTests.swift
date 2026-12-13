import CoreKit
import XCTest

@testable import TasksFeature

final class RepeatRuleDraftTests: XCTestCase {

    // MARK: - Properties
    /// A Thursday, 25 November 2027.
    private let taskDay = "2027-11-25"

    // MARK: - Switching frequency
    func testSwitchingToWeeklyPicksTheTasksWeekdaySoTheRuleCanBeSaved() {
        let rule = RepeatRuleDraft.switched(RepeatRule(frequency: .daily), to: .weekly, date: taskDay)
        XCTAssertEqual(rule.frequency, .weekly)
        XCTAssertEqual(rule.weekdays, [4])
    }

    func testSwitchingToMonthlyPicksTheTasksDayOfTheMonth() {
        let rule = RepeatRuleDraft.switched(RepeatRule(frequency: .daily), to: .monthly, date: taskDay)
        XCTAssertEqual(rule.monthDays, [25])
        XCTAssertEqual(rule.weekday, 4)
    }

    func testSwitchingToYearlyStartsOnTheTasksDateNotTheFirstOfJanuary() {
        let weekly = RepeatRule(frequency: .weekly, weekdays: [1], ordinal: 2)
        let rule = RepeatRuleDraft.switched(weekly, to: .yearly, date: taskDay)
        XCTAssertEqual(rule.month, 11)
        XCTAssertEqual(rule.day, 25)
        XCTAssertNil(rule.ordinal)
    }

    func testSwitchingKeepsTheDaysAlreadyChosen() {
        let chosen = RepeatRule(frequency: .daily, weekdays: [1, 3], monthDays: [5], month: 3, day: 8)
        XCTAssertEqual(RepeatRuleDraft.switched(chosen, to: .weekly, date: taskDay).weekdays, [1, 3])
        XCTAssertEqual(RepeatRuleDraft.switched(chosen, to: .monthly, date: taskDay).monthDays, [5])
        let yearly = RepeatRuleDraft.switched(chosen, to: .yearly, date: taskDay)
        XCTAssertEqual(yearly.month, 3)
        XCTAssertEqual(yearly.day, 8)
    }

    // MARK: - Choosing the basis
    func testChoosingAfterCompletionForSpecificDatesSwitchesToADailyRepeatThatSavesAsFloating() {
        let dates = RepeatRule(frequency: .dates, dates: ["2027-12-01"])
        let rule = RepeatRuleDraft.settingBasis(dates, afterCompletion: true, date: taskDay)

        XCTAssertEqual(rule.frequency, .daily)
        XCTAssertTrue(rule.afterCompletion)
        let saved = RepeatRuleDraft.normalized(rule, ending: .never, pickedDates: [], start: taskDay)
        XCTAssertEqual(saved.frequency, .daily)
        XCTAssertTrue(saved.afterCompletion)
    }

    func testChoosingTheBasisKeepsTheFrequencyOtherwise() {
        let dates = RepeatRule(frequency: .dates, dates: ["2027-12-01"])
        XCTAssertEqual(RepeatRuleDraft.settingBasis(dates, afterCompletion: false, date: taskDay).frequency, .dates)

        let weekly = RepeatRule(frequency: .weekly, weekdays: [4])
        let floating = RepeatRuleDraft.settingBasis(weekly, afterCompletion: true, date: taskDay)
        XCTAssertEqual(floating.frequency, .weekly)
        XCTAssertTrue(floating.afterCompletion)
        XCTAssertFalse(RepeatRuleDraft.settingBasis(floating, afterCompletion: false, date: taskDay).afterCompletion)
    }

    // MARK: - Specific dates
    func testASpecificDateIsPickedAndSavedAsTheSameGregorianDay() throws {
        let picked = try XCTUnwrap(RepeatRuleDraft.components("2026-12-10"))
        XCTAssertEqual(picked.calendar?.identifier, .gregorian)

        let rule = RepeatRule(frequency: .dates)
        let saved = RepeatRuleDraft.normalized(rule, ending: .never, pickedDates: [picked], start: taskDay)
        XCTAssertEqual(saved.dates, ["2026-12-10"])
    }

    func testADayPickedInAnotherCalendarIsSavedAsItsGregorianDay() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = .current
        let picked = DateComponents(calendar: buddhist, year: 2569, month: 12, day: 10)

        let rule = RepeatRule(frequency: .dates)
        let saved = RepeatRuleDraft.normalized(rule, ending: .never, pickedDates: [picked], start: taskDay)
        XCTAssertEqual(saved.dates, ["2026-12-10"])
    }
}
