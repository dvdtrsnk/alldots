import SharedSDK
import XCTest

@testable import CoreKit

/// The repeats a new item can have, between the shared layer and Swift.
@MainActor
final class NewItemRepeatMappingTests: XCTestCase {

    func testEveryRepeatMapsBothWays() {
        let repeats: [(CoreKit.NewItemRepeat, SharedSDK.NewItemRepeat)] = [
            (.never, .never), (.daily, .daily), (.weekdays, .weekdays), (.weekly, .weekly), (.monthly, .monthly),
            (.yearly, .yearly)
        ]
        for (swift, kotlin) in repeats {
            XCTAssertEqual(swift.shared, kotlin)
            XCTAssertEqual(CoreKit.NewItemRepeat(kotlin), swift)
        }
    }

    func testARepeatIsOfferedForTheKindsThatCanHaveIt() {
        XCTAssertEqual(CoreKit.NewItemRepeat.choices(for: .task), CoreKit.NewItemRepeat.allCases)
        XCTAssertEqual(
            CoreKit.NewItemRepeat.choices(for: .event), [.never, .daily, .weekdays, .weekly, .monthly]
        )
    }
}
