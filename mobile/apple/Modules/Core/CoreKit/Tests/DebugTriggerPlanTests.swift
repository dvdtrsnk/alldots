import XCTest

@testable import CoreKit

/// The debug shortcut triggers: codes and identifiers of a form no real trigger has, so the two never meet.
final class DebugTriggerPlanTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    func testEveryCodeIsADashAndANumberWhichNoRealTriggerCodeIs() {
        XCTAssertEqual(DebugTriggerPlan.codes, ["D-1", "D-2", "D-3", "D-4", "D-5", "D-6"])
        for code in DebugTriggerPlan.codes {
            XCTAssertNil(code.wholeMatch(of: /[0-9][A-Z]/), "a real trigger's code is a digit and a letter: \(code)")
            XCTAssertNotEqual(code, SleepShortcutTrigger.sleepModeOnCode)
        }
    }

    func testTheIdentifierNamesTheCodeAndTheSecondAndReadsBack() {
        let date = now.addingTimeInterval(90)

        let identifier = DebugTriggerPlan.identifier(code: "D-3", at: date)

        XCTAssertEqual(identifier, "debugtrigger.D-3.1800000090")
        XCTAssertEqual(DebugTriggerPlan.code(ofIdentifier: identifier), "D-3")
    }

    func testAnIdentifierThatIsNotADebugTriggersIsNotRead() {
        let others = [
            "trigger.\(UUID().uuidString).2026-12-19",
            "reminder.e1",
            "debugtrigger.D-9.1800000090",
            "debugtrigger.D-1",
            "debugtrigger."
        ]
        for identifier in others {
            XCTAssertNil(DebugTriggerPlan.code(ofIdentifier: identifier), identifier)
        }
    }

    func testTheIdentifierPrefixIsNeitherTheRealTriggersNorOneOfThem() {
        XCTAssertFalse(DebugTriggerPlan.identifierPrefix.hasPrefix(SleepTriggerPlan.identifierPrefix))
        XCTAssertFalse(SleepTriggerPlan.identifierPrefix.hasPrefix(DebugTriggerPlan.identifierPrefix))
    }

    func testTheBodyEndsWithTheCodeInParenthesesWhichIsWhatAShortcutFiltersOn() {
        let body = DebugTriggerPlan.body(line: "Debug trigger", code: "D-2")

        XCTAssertEqual(body, "Debug trigger (D-2)")
        for real in ["(2A)", "(ON)", "(OFF)"] {
            XCTAssertFalse(body.contains(real), "a real shortcut filters on \(real)")
        }
    }

    func testAMomentIsInWholeSecondsAndMustBeAfterNow() {
        XCTAssertEqual(
            DebugTriggerPlan.moment(at: now.addingTimeInterval(10.9), after: now),
            now.addingTimeInterval(10)
        )
        XCTAssertNil(DebugTriggerPlan.moment(at: now, after: now))
        XCTAssertNil(DebugTriggerPlan.moment(at: now.addingTimeInterval(0.9), after: now), "rounds down to now")
        XCTAssertNil(DebugTriggerPlan.moment(at: now.addingTimeInterval(-60), after: now))
    }
}
