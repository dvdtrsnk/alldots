import XCTest

@testable import CoreKit

/// When a chat says that a file could not be read.
final class UnreadableFileBarTests: XCTestCase {

    func testTheBarFollowsTheReadsAndThePerson() {
        let start = UnreadableFileBar.Event.readStarted
        let fine = { UnreadableFileBar.Event.readEnded(read: $0, failed: false) }
        let failed = { UnreadableFileBar.Event.readEnded(read: $0, failed: true) }
        let close = UnreadableFileBar.Event.closed
        // What happens, and whether the bar shows after it.
        let cases: [(String, [UnreadableFileBar.Event], Bool)] = [
            ("nothing", [], false),
            ("one read that fails", [start, failed(1)], true),
            ("a separate readable one after it", [start, failed(1), start, fine(2)], false),
            ("a separate one still running keeps it", [start, failed(1), start], true),
            ("overlapping, the failure ends first", [start, start, failed(1), fine(2)], true),
            ("overlapping, the failure ends last", [start, start, fine(1), failed(2)], true),
            ("one started after the failure, an older one running", [start, start, failed(2), start, fine(3)], false),
            ("then the older one ends", [start, start, failed(2), start, fine(3), fine(1)], false),
            ("closed, then an overlapping readable one ends", [start, start, failed(1), close, fine(2)], false),
            ("closed, then an overlapping failure ends", [start, start, fine(1), close, failed(2)], true),
            ("two overlapping failures, closed between", [start, start, failed(1), close, failed(2)], true),
            ("closed while two run, a failure, then readable", [start, start, close, failed(1), fine(2)], true),
            ("a separate readable one after a close", [start, failed(1), close, start, fine(2)], false),
            ("a separate failure after a close", [start, failed(1), close, start, failed(2)], true)
        ]
        for (name, events, isShown) in cases {
            var bar = UnreadableFileBar()
            events.forEach { bar.apply($0) }
            XCTAssertEqual(bar.isShown, isShown, name)
        }
    }
}
