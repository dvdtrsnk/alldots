import CoreKit
@testable import MacShell
import XCTest

@MainActor
final class MacAccountRowTests: XCTestCase {

    func testTheSignOutQuestionNamesWhatItWouldDeleteAndNotWhatWaits() throws {
        let page = SyncStatusState(offline: true, waiting: 0, failed: 0, lostOnSignOut: 2)
        XCTAssertTrue(try XCTUnwrap(MacAccountRow.lost(in: page)).contains("2"))
        let capture = SyncStatusState(offline: true, waiting: 1, failed: 0, lostOnSignOut: 0)
        XCTAssertNil(MacAccountRow.lost(in: capture))
    }
}
