import CoreKit
@testable import MacHabits
import MacKit
import XCTest

/// Where the pages of the habits go, what they write and what they say.
@MainActor
final class HabitEffectsTests: XCTestCase {

    func testAPageOpensTheTaskAndLeavesWhenItIsOver() async throws {
        for destination in [MacDestination.habits, .habit(seriesId: "a")] {
            let model = ScriptedHabitsScreenModel(state: HabitsState(phase: .content, habits: [.test("a")]))
            let models = ScriptedScreenModelFactory()
            models.habits = { model }
            let page = try ShownPage(MacHabitsPages.view(for: destination, models: models))
            await page.check(model, [
                (.showTask(itemId: "t"), .open(.item(kind: .task, id: "t"), .peek)), (.close, .leave)
            ])
            page.close()
        }
    }

    func testTheTaskOfAHabitOfASharedProjectOpensInItsTenant() async throws {
        for destination in [MacDestination.habits, .habit(seriesId: "a")] {
            let model = ScriptedHabitsScreenModel(state: HabitsState(phase: .content, habits: [.test("a")]))
            let models = ScriptedScreenModelFactory()
            models.habits = { model }
            let page = try ShownPage(MacHabitsPages.view(for: destination, models: models))
            await page.check(model, [
                (.showTask(itemId: "t", spaceId: "s"), .open(.item(kind: .task, id: "t", spaceId: "s"), .peek))
            ])
            page.close()
        }
    }

    func testACompletionOutlivesThePageUntilItIsWritten() async throws {
        let model = ScriptedHabitsScreenModel(state: HabitsState(phase: .content, completing: ["a"]))
        var store: ScreenStore<HabitsState, HabitsAction, HabitsEffect>? = ScreenStore(model)
        weak var kept = store
        store?.write(.complete(seriesId: "a"))
        store = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(kept)
        XCTAssertEqual(model.actions, [.complete(seriesId: "a")])
        model.publish(HabitsState(phase: .content))
        for _ in 0..<100 where kept != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(kept)
    }

    func testAChangeThatWasNotSavedIsSaidWithItsReason() throws {
        XCTAssertNil(HabitsState(phase: .content).failureText)
        let offline = try XCTUnwrap(HabitsState(writeFailed: true, writeFailure: .unavailable).failureText)
        let refused = try XCTUnwrap(HabitsState(writeFailed: true, writeFailure: .rejected).failureText)
        XCTAssertNotEqual(offline, refused)
    }

    func testTheSpokenSummaryHasTheBestStreakAndTheRate() {
        let spoken = HabitsState.preview.habits[0].spokenSummary(today: "2026-12-22")
        for part in ["21", HabitFormatting.percent(0.9)] { XCTAssertTrue(spoken.contains(part), spoken) }
        XCTAssertFalse(spoken.contains("%@") || spoken.contains("lld"), spoken)
    }
}
