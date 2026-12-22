import CoreKit
@testable import MacSemp
import XCTest

final class SempApprovalCopyTests: XCTestCase {

    func testARequestThatEndsALinkNamesTheItemAndWhatItGets() throws {
        let item = SempApprovalItem(
            id: "a", descriptionKey: "approval.breaksLink",
            descriptionParams: ["itemName": "Glasses", "newValueName": "Xmas"]
        )
        XCTAssertNotEqual(item.title, SempApprovalItem(id: "b").title)
        let target = try XCTUnwrap(item.target)
        XCTAssertTrue(target.contains("Glasses") && target.contains("Xmas"), target)
        let unlink = SempApprovalItem(
            id: "a", descriptionKey: "approval.breaksLink", descriptionParams: ["itemName": "Glasses"]
        )
        XCTAssertFalse(try XCTUnwrap(unlink.target).contains("–"))
    }

    func testADatabaseOfTheAppIsNamedInThePersonsWordsAndAnyOtherAsItIs() throws {
        func target(_ database: String) throws -> String {
            try XCTUnwrap(SempApprovalItem(
                id: "a", descriptionKey: "approval.itemDelete",
                descriptionParams: ["itemName": "Menu", "databaseName": database]
            ).target)
        }
        XCTAssertFalse(try target("tasks").contains("tasks"))
        XCTAssertTrue(try target("Vinyls").contains("Vinyls"))
    }

    func testARequestWithoutWordingReadsAsItsCall() {
        let item = SempApprovalItem(id: "a", descriptionKey: "approval.new", callLabel: "thing.do")
        XCTAssertEqual(item.title, "thing.do")
        XCTAssertNil(SempApprovalItem(id: "a", descriptionKey: "approval.new").target)
    }
}
