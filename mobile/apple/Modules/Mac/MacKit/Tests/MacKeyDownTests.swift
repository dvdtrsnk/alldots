import AppKit
@testable import MacKit
import XCTest

@MainActor
final class MacKeyDownTests: XCTestCase {

    func testATextTakesEveryKeyAndAReadOnlyOneOnlyThoseWithCommand() {
        let plain = MacKeyPress(.character("e"))
        let command = MacKeyPress(.character("a"), isCommand: true)
        XCTAssertFalse(MacKeyDownView.isTaken(plain, by: NSView()))
        XCTAssertFalse(MacKeyDownView.isTaken(command, by: nil))
        XCTAssertTrue(MacKeyDownView.isTaken(plain, by: NSTextView()))
        XCTAssertTrue(MacKeyDownView.isTaken(command, by: NSTextView()))
        XCTAssertFalse(MacKeyDownView.isTaken(plain, by: ReadOnlyTextView()))
        XCTAssertTrue(MacKeyDownView.isTaken(command, by: ReadOnlyTextView()))
    }

    func testAHeldKeyGoesOnMovingAndNeverDecidesAgain() {
        func handed(_ key: MacKeyPress.Key, isCommand: Bool = false) -> Int {
            var count = 0
            for isRepeat in [false, true, true] {
                let press = MacKeyPress(
                    key, isShift: false, isCommand: isCommand, isOption: false, isControl: false, isRepeat: isRepeat
                )
                XCTAssertTrue(MacKeyDownView.hand(press) { _ in count += 1; return true })
            }
            return count
        }
        for key in [MacKeyPress.Key.downArrow, .leftArrow, .pageDown, .home, .character("j")] {
            XCTAssertEqual(handed(key), 3, "\(key)")
        }
        for key in [MacKeyPress.Key.delete, .return, .space, .tab, .escape, .character("e")] {
            XCTAssertEqual(handed(key), 1, "\(key)")
        }
        XCTAssertEqual(handed(.delete, isCommand: true), 1)
    }

    private final class ReadOnlyTextView: NSTextView, MacReadOnlyText {}
}
