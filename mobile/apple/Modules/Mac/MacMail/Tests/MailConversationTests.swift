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

    // MARK: - Writes
    func testAWriteIsFinishedAlsoWhenItsConversationIsLeft() async throws {
        let file = MailAttachmentItem(
            attachmentId: "f", filename: "a.pdf", contentType: "application/pdf", byteSize: 1,
            project: MailLinkedValue(text: nil, link: nil), savePhase: .saving
        )
        let message = MailMessageItem(emailId: "e", fromName: "", fromAddress: "", attachments: [file])
        for busy in [
            MailThreadState(acting: true), MailThreadState(creatingTask: true), MailThreadState(sendPhase: .sending),
            MailThreadState(messages: [message])
        ] {
            let model = ScriptedMailThreadScreenModel(state: busy)
            weak var left: MailThreadStore?
            do {
                let store = MailThreadStore(model)
                left = store
                store.sendKeeping(.markUnread)
            }
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(left)
            model.publish(MailThreadState())
            for _ in 0..<200 where left != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(left)
        }
    }

    func testSignalsAreSavedAlsoWhenTheirPageIsLeft() async throws {
        for busy in [ProjectMailSignalsState(saving: true), ProjectMailSignalsState(assigning: true)] {
            let model = ScriptedProjectMailSignalsScreenModel(state: busy)
            weak var left: MailSignalsStore?
            do {
                let store = MailSignalsStore(model)
                left = store
                store.sendKeeping(.save)
            }
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(left)
            model.publish(ProjectMailSignalsState())
            for _ in 0..<200 where left != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(left)
        }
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
