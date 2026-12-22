import CoreKit
@testable import MacMail
import XCTest

@MainActor
final class MailConversationTests: XCTestCase {

    private func messages(_ count: Int, open: Int?) -> [MailMessageItem] {
        (0..<count).map { index in
            MailMessageItem(emailId: "e\(index)", fromName: "", fromAddress: "", expanded: index == open)
        }
    }

    func testTheMiddleOfALongConversationIsOneLineWithTheFirstAndTheLastTwoShown() {
        XCTAssertEqual(MailConversationView.hiddenRange(messages(14, open: 13)), 1..<12)
        XCTAssertEqual(MailConversationView.hiddenRange(messages(6, open: 5)), 1..<4)
        XCTAssertNil(MailConversationView.hiddenRange(messages(5, open: 4)))
        XCTAssertNil(MailConversationView.hiddenRange(messages(14, open: nil)))
        XCTAssertNil(MailConversationView.hiddenRange([]))
    }
}
