@testable import MacKit
import XCTest

@MainActor
final class MacAccessibilityDemandTests: XCTestCase {

    func testTheRequestLastsUntilItsLastUserLetsGo() {
        var written: [Bool] = []
        let demand = MacAccessibilityDemand(read: { written.last ?? false }, write: { written.append($0) })
        let first = demand.use()
        let second = demand.use()
        first()
        first()
        XCTAssertEqual(written, [true])
        second()
        XCTAssertEqual(written, [true, false])
    }

    func testARequestThatWasThereBeforeStays() {
        var written: [Bool] = []
        let demand = MacAccessibilityDemand(read: { true }, write: { written.append($0) })
        demand.use()()
        XCTAssertEqual(written, [])
    }
}
