import CoreKit
import XCTest

@testable import MailFeature

final class MailRefusalMessageTests: XCTestCase {

    func testEveryRefusalHasItsOwnText() {
        let messages = MailRefusal.allCases.map(\.message)
        for (refusal, message) in zip(MailRefusal.allCases, messages) {
            XCTAssertFalse(message.isEmpty, "\(refusal)")
            XCTAssertFalse(message.hasPrefix("mail.refusal."), "\(refusal) has no catalog entry")
        }
        XCTAssertEqual(Set(messages).count, messages.count)
    }

    func testARefusalIsSaidInsteadOfTheFailureItStandsFor() {
        let drafts = MailRefusal.draftsFolderMissing.message
        XCTAssertEqual(FailureKind.message(for: .rejected, refusal: .draftsFolderMissing), drafts)
        XCTAssertEqual(FailureKind.sendMessage(for: .rejected, refusal: .draftsFolderMissing), drafts)
        XCTAssertNotEqual(FailureKind.sendMessage(for: .rejected), drafts)
        XCTAssertEqual(
            FailureKind.message(for: .rejected),
            String(localized: "failure.rejected", bundle: .module)
        )
    }

    func testEveryFailureKindHasItsSendMessage() {
        let failed = String(localized: "mail.send.failed", bundle: .module)
        let expected: [(FailureKind?, String)] = [
            (.rejected, String(localized: "mail.send.rejected", bundle: .module)),
            (.unavailable, String(localized: "mail.send.unavailable", bundle: .module)),
            (.invalidData, failed),
            (.unauthorized, failed),
            (.notFound, failed),
            (nil, failed)
        ]
        for (failure, message) in expected {
            XCTAssertEqual(FailureKind.sendMessage(for: failure), message, "\(String(describing: failure))")
        }
    }

    func testAnActionAlertWithoutARefusalKeepsTheGenericText() {
        XCTAssertEqual(MailRefusal.actionMessage(for: nil), String(localized: "mail.failure.message", bundle: .module))
        XCTAssertEqual(
            MailRefusal.actionMessage(for: .noReceivedMessage),
            MailRefusal.noReceivedMessage.message
        )
    }
}
