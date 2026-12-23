import CoreKit
import XCTest

@testable import SleepFeature

final class SleepShortcutFileTests: XCTestCase {

    func testEveryBundledCodeHasTheShortShapeAndAShortcutFile() {
        let codes = SleepShortcutFile.availableCodes
        XCTAssertFalse(codes.isEmpty)
        for code in codes {
            XCTAssertNotNil(code.range(of: "^[2-9][A-Z]$", options: .regularExpression), code)
            let trigger = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: code)
            XCTAssertNotNil(SleepShortcutFile.staged(for: trigger), code)
        }
    }

    func testTheBundledFilesAreTheCodesEveryAppHandsOut() {
        XCTAssertEqual(SleepShortcutFile.availableCodes, SleepTriggerPlan.shortcutCodes)
    }

    func testAStagedShortcutIsNamedAfterTheTriggerAndKeepsTheSignedBytes() throws {
        let code = try XCTUnwrap(SleepShortcutFile.availableCodes.first)
        let trigger = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: code)
        let staged = try XCTUnwrap(SleepShortcutFile.staged(for: trigger))
        XCTAssertEqual(staged.deletingPathExtension().lastPathComponent, SleepShortcutFile.name(of: trigger))
        XCTAssertTrue(SleepShortcutFile.name(of: trigger).hasSuffix("(\(code))"))
        XCTAssertEqual(try Data(contentsOf: staged).prefix(4), Data("AEA1".utf8))
    }

    func testACodeTheBundleDoesNotHoldHasNoShortcut() {
        let trigger = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: "AA")
        XCTAssertNil(SleepShortcutFile.staged(for: trigger))
    }

    func testATriggerWithACodeOutsideTheBundleGetsAFreeBundledOne() throws {
        let codes = SleepShortcutFile.availableCodes
        let old = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: "AA")
        XCTAssertEqual(SleepShortcutFile.bundledCode(for: old, others: [codes[0]]), codes[1])
        let kept = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: codes[2])
        XCTAssertEqual(SleepShortcutFile.bundledCode(for: kept, others: [codes[0]]), codes[2])
        XCTAssertNil(SleepShortcutFile.bundledCode(for: old, others: Set(codes)))
    }

    func testTheSleepModeShortcutsAreBundledButNeverHandedOutAsACustomCode() throws {
        XCTAssertFalse(SleepShortcutFile.availableCodes.contains("ON"))
        XCTAssertFalse(SleepShortcutFile.availableCodes.contains("OFF"))
        let sleepOn = SleepShortcutTrigger.sleepModeOn()
        XCTAssertEqual(SleepShortcutFile.bundledCode(for: sleepOn, others: Set(SleepShortcutFile.availableCodes)), "ON")
        let stagedOn = try XCTUnwrap(SleepShortcutFile.staged(for: sleepOn))
        XCTAssertEqual(try Data(contentsOf: stagedOn).prefix(4), Data("AEA1".utf8))
        XCTAssertTrue(SleepShortcutFile.name(of: sleepOn).hasSuffix("(ON)"))
    }

    func testTheShortcutThatTurnsSleepModeOffIsStagedUnderTheNameTheAppRunsItBy() throws {
        let staged = try XCTUnwrap(SleepShortcutFile.stagedSleepModeOff())
        XCTAssertEqual(staged.deletingPathExtension().lastPathComponent, SleepModeOff.shortcutName)
        XCTAssertEqual(try Data(contentsOf: staged).prefix(4), Data("AEA1".utf8))
    }
}
