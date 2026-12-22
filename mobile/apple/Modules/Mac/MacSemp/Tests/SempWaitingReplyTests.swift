import Foundation
@testable import MacSemp
import XCTest

final class SempWaitingReplyTests: XCTestCase {

    func testAWaitingReplySaysHowItReallyStands() {
        typealias Stage = SempWaitingReply.Stage
        let now = Date(timeIntervalSince1970: 10_000)
        let fresh = now.addingTimeInterval(-59)
        let old = now.addingTimeInterval(-60)
        XCTAssertEqual(Stage(phase: .thinking, since: fresh, isAsking: true, now: now), .thinking)
        XCTAssertEqual(Stage(phase: .thinking, since: old, isAsking: true, now: now), .notTaken)
        XCTAssertEqual(Stage(phase: .thinking, since: nil, isAsking: true, now: now), .thinking)
        XCTAssertEqual(Stage(phase: .working, since: old, isAsking: true, now: now), .working)
        XCTAssertEqual(Stage(phase: .working, since: old, isAsking: false, now: now), .givenUp)
        XCTAssertEqual(Stage(phase: .thinking, since: fresh, isAsking: false, now: now), .givenUp)
    }
}
