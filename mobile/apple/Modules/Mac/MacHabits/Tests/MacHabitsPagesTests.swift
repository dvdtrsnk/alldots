import CoreKit
@testable import MacHabits
import MacKit
import XCTest

@MainActor
final class MacHabitsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacHabitsPages.view(for: .habits, models: models))
        XCTAssertNotNil(MacHabitsPages.view(for: .habit(seriesId: "s"), models: models))
        XCTAssertNil(MacHabitsPages.view(for: .inbox, models: models))
    }

    func testAHabitThatWasDoneTodayOrIsOpenBelongsToToday() {
        let sections = HabitSections([
            .test("free"), .test("open", todayMark: .pending, openDay: "2026-12-22"), .test("done", todayMark: .done),
            .test("late", openDay: "2026-12-21"), .test("ended", ended: true, todayMark: .done)
        ])
        XCTAssertEqual(sections.today.map(\.id), ["open", "done", "late"])
        XCTAssertEqual(sections.running.map(\.id), ["free"])
        XCTAssertEqual(sections.ended.map(\.id), ["ended"])
        XCTAssertEqual(sections.doneToday, 1)
        XCTAssertEqual(sections.ids, ["open", "done", "late", "free", "ended"])
    }

    func testCompletingAnEarlierDayNamesIt() {
        let today = "2026-12-22"
        let plain = HabitRow.test("a", openDay: today).completeText(today: today)
        let named = HabitRow.test("a", openDay: "2026-12-21").completeText(today: today)
        XCTAssertNotEqual(plain, named)
        XCTAssertTrue(named.contains("21"), named)
    }

    func testTheColumnsOfTheListFitTheWidthTheyAreGiven() {
        for width in stride(from: CGFloat(430), through: 1_600, by: 35) {
            let layout = HabitGridLayout(width: width)
            let numbers = HabitGridLayout.number * (layout.showsNumbers ? 3 : 1)
            let mondays = CGFloat((layout.dayCount + 6) / 7)
            let days = CGFloat(layout.dayCount) * HabitGridLayout.cell + mondays * HabitGridLayout.weekGap
            let used = HabitGridLayout.check + layout.name + days + numbers + HabitGridLayout.trailing
            XCTAssertLessThanOrEqual(used, width + 0.5, "\(width)")
            XCTAssertGreaterThanOrEqual(layout.name, 90)
            XCTAssertTrue((7...42).contains(layout.dayCount))
        }
    }
}

// MARK: - Fixture
extension HabitRow {

    static func test(
        _ id: String,
        ended: Bool = false,
        todayMark: HabitMark? = nil,
        openDay: String? = nil
    ) -> HabitRow {
        HabitRow(
            id: id, name: id, ended: ended, currentStreak: 0, bestStreak: 0, doneCount: 0, rate30: nil, rate90: nil,
            rateAll: nil, weekdayRates: Array(repeating: nil, count: 7), lastDoneOn: nil, todayMark: todayMark,
            openDay: openDay, currentItemId: nil, days: []
        )
    }
}
