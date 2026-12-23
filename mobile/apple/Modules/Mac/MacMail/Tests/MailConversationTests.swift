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
    // MARK: - Semp's reply
    func testWhatIsTypedOverSempsReplyStaysUntilTheReplyIsGone() {
        func draft(_ id: String, _ body: String) -> MailSempDraft { MailSempDraft(id: id, body: body, recipients: []) }
        var reply = MailSempReply()
        reply.show(draft("a", "First"))
        reply.show(draft("a", "Second"))
        XCTAssertEqual(reply.text, "Second")
        reply.text = "Mine"
        for next in [draft("a", "Third"), draft("b", "Another")] {
            reply.show(next)
            XCTAssertEqual(reply.text, "Mine")
        }
        reply.show(nil)
        reply.show(draft("c", "Next"))
        XCTAssertEqual(reply.text, "Next")
    }

    // MARK: - Signals
    func testEveryChangeOfASignalBeingTypedIsSentAlsoOneBackToTheTextBefore() {
        let model = ScriptedProjectMailSignalsScreenModel(state: ProjectMailSignalsState())
        let input = MailSignalsStore(model).input(.domains)
        input.wrappedValue = "x"
        input.wrappedValue = ""
        XCTAssertEqual(model.actions, [.editInput(.domains, text: "x"), .editInput(.domains, text: "")])
    }
}
