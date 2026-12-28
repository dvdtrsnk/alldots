import CoreKit
@testable import MacCollections
import XCTest

final class ChoiceTicksTests: XCTestCase {

    func testTheTicksAreTheItemsAgainOnceNothingIsWritten() {
        XCTAssertEqual(ChoiceTicks.settled(["mine"], held: ["hers"], isWriting: true), ["mine"])
        XCTAssertEqual(ChoiceTicks.settled(["mine"], held: ["hers"], isWriting: false), ["hers"])
    }

    func testAClickNamesTheTicksItWasMadeOverWhenTheItemHoldsOthers() {
        func edit(to keys: [String], over selection: [String], held: [String]) -> ItemAction.Edit? {
            ChoiceTicks.edit(of: "tags", to: keys, over: selection, held: held)
        }
        let both = ["a", "b"]
        XCTAssertEqual(edit(to: both, over: ["a"], held: ["a"]), .setChoices(propertyKey: "tags", keys: both))
        XCTAssertEqual(edit(to: both, over: ["b", "c"], held: ["c", "b"]), .setChoices(propertyKey: "tags", keys: both))
        XCTAssertEqual(
            edit(to: both, over: ["a"], held: ["c"]),
            .setChoices(propertyKey: "tags", keys: both, shown: ["a"])
        )
        XCTAssertEqual(
            edit(to: [], over: [], held: ["c"]),
            .setChoices(propertyKey: "tags", keys: [], shown: [])
        )
        XCTAssertNil(edit(to: ["a"], over: both, held: ["a"]), "the item holds it already")
    }
}
