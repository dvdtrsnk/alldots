import CoreKit
import XCTest

@testable import SleepFeature

final class SleepTriggerListTests: XCTestCase {

    private let alarm = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "2A")
    private let bedtime = SleepShortcutTrigger(id: "b", anchor: .bedtime, offsetMinutes: -30, code: "3B")
    private let sleepOn = SleepShortcutTrigger.sleepModeOn(id: "s")

    func testSavingAddsANewTriggerAndReplacesOneWithTheSameId() {
        var moved = alarm
        moved.offsetMinutes = -45

        XCTAssertEqual([alarm].saving(bedtime), [alarm, bedtime])
        XCTAssertEqual([alarm, bedtime].saving(moved), [moved, bedtime])
    }

    func testRemovingDropsOnlyTheTriggerWithThatIdAndKeepsTheOrder() {
        XCTAssertEqual([alarm, bedtime, sleepOn].removing(id: "b"), [alarm, sleepOn])
        XCTAssertEqual([alarm].removing(id: "missing"), [alarm])
    }

    func testTheCustomTriggersAndTheSleepModeOneAreToldApart() {
        let triggers = [alarm, sleepOn, bedtime]

        XCTAssertEqual(triggers.custom, [alarm, bedtime])
        XCTAssertEqual(triggers.sleepModeOn, sleepOn)
        XCTAssertNil([alarm].sleepModeOn)
    }

    func testAChangeLeavesTheOriginalListAsItWas() {
        let original = [alarm]

        _ = original.saving(bedtime)
        _ = original.removing(id: alarm.id)

        XCTAssertEqual(original, [alarm])
    }
}
