import CoreKit
import MacKit
@testable import MacSleep
import XCTest

@MainActor
final class MacSleepPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacSleepPages.view(for: .sleep(), models: models))
        XCTAssertNotNil(MacSleepPages.view(for: .sleep(night: "2026-12-21"), models: models))
        XCTAssertNil(MacSleepPages.view(for: .habits, models: models))
    }

    func testASettingIsWrittenRightAfterItChanges() {
        let model = ScriptedSleepScreenModel(state: SleepState(phase: .ready))
        let store = SleepStore(model)
        store.setting(.setSwitch(.muteSemp, isOn: false))
        XCTAssertEqual(model.actions, [.setSwitch(.muteSemp, isOn: false), .commitSettings])
    }

    func testASettingChangedDuringAWriteWaitsForIt() async throws {
        var saving = SleepState(phase: .ready)
        saving.saving = true
        let model = ScriptedSleepScreenModel(state: saving)
        let store = SleepStore(model)
        store.setting(.pickSound(.birds))
        XCTAssertEqual(model.actions, [])
        saving.saving = false
        model.publish(saving)
        for _ in 0..<50 where model.actions.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(model.actions, [.pickSound(.birds), .commitSettings])
    }

    func testAWriteOutlivesThePageThatAskedForIt() async throws {
        var saving = SleepState(phase: .ready)
        saving.saving = true
        let model = ScriptedSleepScreenModel(state: saving)
        var store: SleepStore? = SleepStore(model)
        weak var kept = store
        store?.write(.draft(.commitNight))
        store = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(kept)
        saving.saving = false
        model.publish(saving)
        for _ in 0..<50 where kept != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(kept)
    }

    func testTheArrowsOfATimeFieldMoveByTheStepOfTheDial() {
        let cases = [(1_380, 1_381, 1_385), (1_380, 1_379, 1_375), (1_439, 1_380, 1_444), (1_380, 1_290, 1_290)]
        for (from, picked, expected) in cases {
            XCTAssertEqual(SleepTimeField.stepped(from: from, to: picked, step: 5), expected, "\(from) to \(picked)")
        }
    }

    func testTheCodesAreShortAndNeverMistakenForADigit() {
        XCTAssertEqual(SleepShortcutCodes.all.count, 32)
        XCTAssertEqual(SleepShortcutCodes.all.first, "2A")
        XCTAssertEqual(SleepShortcutCodes.all.last, "3H")
        XCTAssertFalse(SleepShortcutCodes.all.contains { $0.contains("I") || $0.contains("O") })
    }
}
