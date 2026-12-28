import CoreKit
@testable import MacKit
import XCTest

final class FailureMessageTests: XCTestCase {

    func testEveryFailureAndAnUnexpectedOneHaveTheirOwnWords() {
        let failures: [FailureKind?] = [.unavailable, .invalidData, .unauthorized, .notFound, .rejected, nil]
        let words = failures.map(\.macMessage)
        XCTAssertEqual(Set(words).count, failures.count)
        XCTAssertFalse(words.contains { $0.hasPrefix("failure.") })
    }
}
