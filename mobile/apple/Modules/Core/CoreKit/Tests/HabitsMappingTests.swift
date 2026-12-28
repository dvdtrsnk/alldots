import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the habits bridge's mappings between Kotlin and Swift values with Kotlin values built here.
/// Both modules declare these type names, so each is qualified with its module.
final class HabitsMappingTests: XCTestCase {

    // MARK: - State
    @MainActor
    func testHabitsMapsEveryPhaseTheFailureAndTheWriteState() {
        let phases: [(SharedSDK.HabitsPhase, CoreKit.HabitsPhase)] = [
            (.loading, .loading), (.content, .content), (.error, .error)
        ]
        for (shared, expected) in phases {
            let state = SharedSDK.HabitsState(
                phase: shared,
                failure: .unavailable,
                refreshing: true,
                today: "2026-10-16",
                habits: [],
                completing: ["s1"],
                writeFailed: true,
                writeFailure: .rejected
            )
            let mapped = SharedHabitsScreenModel.state(state)
            XCTAssertEqual(mapped.phase, expected)
            XCTAssertEqual(mapped.failure, .unavailable)
            XCTAssertTrue(mapped.refreshing)
            XCTAssertEqual(mapped.today, "2026-10-16")
            XCTAssertEqual(mapped.completing, ["s1"])
            XCTAssertTrue(mapped.writeFailed)
            XCTAssertEqual(mapped.writeFailure, .rejected)
        }
    }

    @MainActor
    func testHabitsMapsAHabitWithItsRatesDaysAndMarks() {
        let marks: [(SharedSDK.HabitMark, CoreKit.HabitMark)] = [
            (.done, .done), (.skipped, .skipped), (.missed, .missed), (.pending, .pending)
        ]
        for (shared, expected) in marks {
            let day = SharedSDK.HabitDayItem(date: "2026-10-16", mark: shared)
            let row = HabitRow(habit(todayMark: shared, days: [day]))
            XCTAssertEqual(row.todayMark, expected)
            XCTAssertEqual(row.days, [HabitDayRow(date: "2026-10-16", mark: expected)])
        }
        let row = HabitRow(habit(todayMark: nil, days: []))
        XCTAssertNil(row.spaceId)
        XCTAssertEqual(HabitRow(habit(todayMark: nil, days: [], spaceId: "s1")).spaceId, "s1")
        XCTAssertEqual(row.id, "s1")
        XCTAssertEqual(row.name, "Stretch")
        XCTAssertEqual(row.currentStreak, 5)
        XCTAssertEqual(row.bestStreak, 12)
        XCTAssertEqual(row.doneCount, 40)
        XCTAssertEqual(row.rate30, 0.5)
        XCTAssertNil(row.rate90)
        XCTAssertEqual(row.rateAll, 0.75)
        XCTAssertEqual(row.weekdayRates, [1, nil, 0.5, nil, nil, nil, nil])
        XCTAssertEqual(row.openDay, "2026-10-16")
        XCTAssertEqual(row.currentItemId, "item-1")
        XCTAssertNil(row.todayMark)
    }

    @MainActor
    func testHabitsMapsEverySectionAndTheCountOfToday() {
        let habits = [
            habit(todayMark: .done, days: []), habit(todayMark: nil, days: [], openDay: nil),
            habit(todayMark: .done, days: [], ended: true)
        ]
        let mapped = SharedHabitsScreenModel.state(
            SharedSDK.HabitsState(
                phase: .content, failure: nil, refreshing: false, today: "2026-10-16", habits: habits, completing: [],
                writeFailed: false, writeFailure: nil
            )
        )
        XCTAssertEqual(mapped.habits.map(\.section), [.today, .running, .ended])
        XCTAssertEqual(mapped.doneToday, 1)
    }

    // MARK: - Actions and effects
    @MainActor
    func testHabitsMapsEveryActionAndEffect() {
        XCTAssertTrue(SharedHabitsScreenModel.action(.retry) is SharedSDK.HabitsActionRetry)
        let tracked = SharedItemDetailsScreenModel.action(.setHabit(true)) as? SharedSDK.ItemDetailsActionSetHabit
        XCTAssertEqual(tracked?.on, true)
        XCTAssertTrue(SharedHabitsScreenModel.action(.refresh) is SharedSDK.HabitsActionRefresh)
        XCTAssertTrue(SharedHabitsScreenModel.action(.dismissFailure) is SharedSDK.HabitsActionDismissFailure)
        let complete = SharedHabitsScreenModel.action(.complete(seriesId: "s1")) as? SharedSDK.HabitsActionComplete
        XCTAssertEqual(complete?.seriesId, "s1")
        let stop = SharedHabitsScreenModel.action(.stopTracking(seriesId: "s2")) as? SharedSDK.HabitsActionStopTracking
        XCTAssertEqual(stop?.seriesId, "s2")
        let open = SharedHabitsScreenModel.action(.openTask(seriesId: "s3")) as? SharedSDK.HabitsActionOpenTask
        XCTAssertEqual(open?.seriesId, "s3")
        XCTAssertEqual(
            SharedHabitsScreenModel.effect(SharedSDK.HabitsEffectShowTask(itemId: "item-1", spaceId: nil)),
            .showTask(itemId: "item-1")
        )
        XCTAssertEqual(
            SharedHabitsScreenModel.effect(SharedSDK.HabitsEffectShowTask(itemId: "item-1", spaceId: "s1")),
            .showTask(itemId: "item-1", spaceId: "s1")
        )
        XCTAssertEqual(SharedHabitsScreenModel.effect(SharedSDK.HabitsEffectClose.shared), .close)
    }

    // MARK: - Overview
    @MainActor
    func testTheOverviewHabitCountsAndTargetAreMapped() {
        XCTAssertEqual(SharedOverviewScreenModel.target(SharedSDK.OverviewTargetHabits.shared), .habits)
        XCTAssertTrue(SharedOverviewScreenModel.action(.open(.habits)) is SharedSDK.OverviewActionOpen)
    }

    // MARK: - Helpers
    private func habit(
        todayMark: SharedSDK.HabitMark?,
        days: [SharedSDK.HabitDayItem],
        openDay: String? = "2026-10-16",
        ended: Bool = false,
        spaceId: String? = nil
    ) -> SharedSDK.HabitItem {
        SharedSDK.HabitItem(
            seriesId: "s1",
            name: "Stretch",
            ended: ended,
            currentStreak: 5,
            bestStreak: 12,
            doneCount: 40,
            rate30: KotlinDouble(double: 0.5),
            rate90: nil,
            rateAll: KotlinDouble(double: 0.75),
            weekdayRates: [KotlinDouble(double: 1), nil, KotlinDouble(double: 0.5), nil, nil, nil, nil],
            lastDoneOn: "2026-10-15",
            todayMark: todayMark,
            openDay: openDay,
            currentItemId: "item-1",
            days: days,
            spaceId: spaceId
        )
    }
}
