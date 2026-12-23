@testable import MacSemp
import XCTest

final class SempComposerTests: XCTestCase {

    func testUpWalksBackThroughTheSentMessagesAndDownReturnsToTheDraft() {
        var recall = SempRecall()
        let sent = ["first", "second"]
        XCTAssertEqual(recall.previous(in: sent, writing: "draft"), "second")
        XCTAssertEqual(recall.previous(in: sent, writing: "second"), "first")
        XCTAssertNil(recall.previous(in: sent, writing: "first"), "There is nothing before the first message")
        XCTAssertEqual(recall.next(in: sent), "second")
        XCTAssertEqual(recall.next(in: sent), "draft")
        XCTAssertNil(recall.next(in: sent))
        XCTAssertFalse(recall.isActive)
    }

    func testLeavingBringsTheDraftBackAndSettlingKeepsTheMessage() {
        var recall = SempRecall()
        XCTAssertNil(recall.leave())
        _ = recall.previous(in: ["sent"], writing: "draft")
        XCTAssertEqual(recall.leave(), "draft")
        _ = recall.previous(in: ["sent"], writing: "draft")
        recall.settle()
        XCTAssertNil(recall.leave())
    }

    func testNothingIsRecalledWithoutSentMessages() {
        var recall = SempRecall()
        XCTAssertNil(recall.previous(in: [], writing: ""))
        XCTAssertFalse(recall.isActive)
    }
}
