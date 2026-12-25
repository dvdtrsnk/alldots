import CoreKit
@testable import MacCollections
import XCTest

final class ChoiceTicksTests: XCTestCase {

    func testTheTicksAreTheItemsAgainOnceNothingIsWritten() {
        XCTAssertEqual(ChoiceTicks.settled(["mine"], held: ["hers"], isWriting: true), ["mine"])
        XCTAssertEqual(ChoiceTicks.settled(["mine"], held: ["hers"], isWriting: false), ["hers"])
    }

    func testAClickNamesTheTicksItWasMadeOverWhenTheItemHoldsOthers() {
        let edit = { ChoiceTicks.edit(of: "tags", to: $0, over: $1, held: $2) }
        let cases: [([String], [String], [String], ItemAction.Edit?)] = [
            (["a", "b"], ["a"], ["a"], .setChoices(propertyKey: "tags", keys: ["a", "b"])),
            (["a", "b"], ["b", "c"], ["c", "b"], .setChoices(propertyKey: "tags", keys: ["a", "b"])),
            (["a", "b"], ["a"], ["c"], .setChoices(propertyKey: "tags", keys: ["a", "b"], shown: ["a"])),
            ([], [], ["c"], .setChoices(propertyKey: "tags", keys: [], shown: [])),
            (["a"], ["a", "b"], ["a"], nil)
        ]
        for (keys, selection, held, expected) in cases {
            XCTAssertEqual(edit(keys, selection, held), expected)
        }
    }
}
