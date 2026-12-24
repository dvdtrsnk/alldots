import CoreKit
import XCTest

final class TypedTimeTests: XCTestCase {

    func testATimeIsReadByTheSharedRule() {
        XCTAssertEqual(TypedTime.parse("9 p.m."), "21:00")
        XCTAssertNil(TypedTime.parse("15 minutes"))
    }
}
