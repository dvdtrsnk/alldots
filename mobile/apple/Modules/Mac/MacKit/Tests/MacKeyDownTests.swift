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

    private final class ReadOnlyTextView: NSTextView, MacReadOnlyText {}
}
