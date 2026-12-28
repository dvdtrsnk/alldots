import CoreKit
import MacKit
@testable import MacMail
import XCTest

final class MailMessagesTests: XCTestCase {

    func testEveryReasonHasItsOwnText() {
        for messages in [MailRefusal.allCases.map(\.message), MailContentUnavailable.allCases.map(\.message)] {
            XCTAssertEqual(Set(messages).count, messages.count)
            XCTAssertFalse(messages.contains { $0.isEmpty || $0.hasPrefix("mail.") })
        }
    }

    func testTheReasonTheServerGaveIsSaidInsteadOfTheFailure() {
        let drafts = MailRefusal.draftsFolderMissing.message
        let rejected: FailureKind? = .rejected
        XCTAssertEqual(rejected.sendMessage(refusal: .draftsFolderMissing), drafts)
        XCTAssertEqual(rejected.draftMessage(refusal: .draftsFolderMissing), drafts)
        XCTAssertEqual(rejected.draftMessage(refusal: nil), rejected.macMessage)
        XCTAssertEqual(rejected.sendMessage(refusal: nil), mailText("mail.send.rejected"))
        XCTAssertEqual(FailureKind?.some(.unavailable).sendMessage(refusal: nil), mailText("mail.send.unavailable"))
        XCTAssertEqual(FailureKind?.none.sendMessage(refusal: nil), mailText("mail.send.failed"))
        XCTAssertEqual(
            MailContentUnavailable.message(for: .unavailable, unavailable: .rateLimited),
            MailContentUnavailable.rateLimited.message
        )
        XCTAssertEqual(MailRefusal.actionMessage(for: nil), mailText("mail.failure.message"))
    }

    func testTheNumberOfSelectedConversationsIsInItsForm() {
        let one = mailText("mail.selected", 1)
        let three = mailText("mail.selected", 3)
        XCTAssertTrue(one.contains("1") && three.contains("3"))
        XCTAssertNotEqual(one.replacing("1", with: ""), three.replacing("3", with: ""))
    }
}
