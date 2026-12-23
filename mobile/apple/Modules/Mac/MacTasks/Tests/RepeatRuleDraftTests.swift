import CoreKit
import XCTest

@testable import MacTasks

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

    // MARK: - Saving
    func testOnlyTheFieldsOfThePatternAreSaved() {
        var draft = RepeatRule(
            frequency: .monthly, weekdays: [1], monthPattern: .workday, monthDays: [5], ordinal: 3, weekday: 2,
            month: 2, day: 31, skipWeekends: true
        )
        func saved(_ ending: RepeatRuleDraft.Ending = .never) -> RepeatRule {
            RepeatRuleDraft.normalized(draft, ending: ending, pickedDates: ["2027-12-01"], start: taskDay)
        }
        XCTAssertEqual(saved(), RepeatRule(frequency: .monthly, monthPattern: .workday, ordinal: 1))
        draft.monthPattern = .weekday
        XCTAssertEqual(saved(), RepeatRule(frequency: .monthly, monthPattern: .weekday, ordinal: 3, weekday: 2))
        draft.monthPattern = .days
        XCTAssertEqual(saved(), RepeatRule(frequency: .monthly, monthDays: [5], skipWeekends: true))
        draft.frequency = .yearly
        XCTAssertEqual(saved(), RepeatRule(frequency: .yearly, ordinal: 3, weekday: 2, month: 2))
        draft.ordinal = nil
        XCTAssertEqual(saved(), RepeatRule(frequency: .yearly, month: 2, day: 29))
        draft.afterCompletion = true
        XCTAssertEqual(saved(), RepeatRule(frequency: .yearly, afterCompletion: true))
    }

    func testTheChosenEndIsSavedAndReadBack() {
        let draft = RepeatRule(frequency: .daily, until: "2028-01-01", count: 7)
        let ends: [(RepeatRuleDraft.Ending, String?, Int?)] = [
            (.never, nil, nil), (.onDate, "2028-01-01", nil), (.afterCount, nil, 7)
        ]
        for (ending, until, count) in ends {
            let saved = RepeatRuleDraft.normalized(draft, ending: ending, pickedDates: [], start: taskDay)
            XCTAssertEqual(saved.until, until)
            XCTAssertEqual(saved.count, count)
            XCTAssertEqual(RepeatRuleDraft.ending(of: saved), ending)
        }
    }

    func testTheEditorStartsFromThePresetOfTheTask() {
        func initial(_ repeats: TaskRepeat, _ rule: RepeatRule? = nil) -> RepeatRule {
            RepeatRuleDraft.initialRule(
                ItemDetailsState(phase: .content, date: taskDay, repeats: repeats, repeatRule: rule)
            )
        }
        XCTAssertEqual(initial(.never).weekdays, [4])
        XCTAssertEqual(initial(.weekdays).weekdays, [1, 2, 3, 4, 5])
        XCTAssertEqual(initial(.daily).frequency, .daily)
        XCTAssertEqual(initial(.monthly).monthDays, [25])
        XCTAssertEqual(initial(.yearly).month, 11)
        let own = RepeatRule(frequency: .weekly, interval: 3, weekdays: [2])
        XCTAssertEqual(initial(.custom, own), own)
    }

    // MARK: - Specific dates
    func testThePickedDatesAreSavedInTheirOrder() {
        let rule = RepeatRule(frequency: .dates)
        let saved = RepeatRuleDraft.normalized(
            rule, ending: .never, pickedDates: ["2027-01-04", "2026-12-10"], start: taskDay
        )
        XCTAssertEqual(saved.dates, ["2026-12-10", "2027-01-04"])
    }

    // MARK: - Validity
    func testARuleThatFallsOnNoDayCannotBeSaved() {
        XCTAssertFalse(RepeatRuleDraft.isValid(RepeatRule(frequency: .weekly)))
        XCTAssertTrue(RepeatRuleDraft.isValid(RepeatRule(frequency: .weekly, weekdays: [1])))
        XCTAssertTrue(RepeatRuleDraft.isValid(RepeatRule(frequency: .weekly, afterCompletion: true)))
        XCTAssertFalse(RepeatRuleDraft.isValid(RepeatRule(frequency: .monthly)))
        XCTAssertTrue(RepeatRuleDraft.isValid(RepeatRule(frequency: .monthly, monthPattern: .workday, ordinal: -1)))
        XCTAssertFalse(RepeatRuleDraft.isValid(RepeatRule(frequency: .dates)))
        XCTAssertTrue(RepeatRuleDraft.isValid(RepeatRule(frequency: .daily)))
    }
}
