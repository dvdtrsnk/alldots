import XCTest

@testable import CoreKit

/// The rules of the shared layer the Mac app asks before it hands an input over.
final class SharedInputRulesTests: XCTestCase {

    func testARecipientAsksTheSharedRuleForItsAddress() {
        XCTAssertTrue(MailRecipient(name: "Petr", address: "petr@novak.cz").hasValidAddress)
        XCTAssertFalse(MailRecipient(name: "Petr", address: "petr").hasValidAddress)
    }

    func testTheFilesOfAnInboxItemAreTheSharedOnes() {
        XCTAssertTrue(InboxAttachmentTypes.mimeTypes.contains("application/pdf"))
        XCTAssertFalse(InboxAttachmentTypes.mimeTypes.contains("image/heic"))
    }
}
