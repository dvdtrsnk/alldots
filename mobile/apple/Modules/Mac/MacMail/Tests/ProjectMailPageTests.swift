import CoreKit
import MacKit
@testable import MacMail
import SwiftUI
import XCTest

@MainActor
final class ProjectMailPageTests: XCTestCase {

    // MARK: - Commands
    func testEachPersonIsOfferedTheCommandsTheirRightsAllow() {
        let cases: [(String, ProjectMailThreadState, [ProjectMailCommand])] = [
            ("owner", state(canRemove: true, canReply: true, hasOwn: true), ProjectMailCommand.allCases),
            ("editor", state(canReply: true), [.reply, .replyAll, .forward]),
            ("viewer", state(), []),
            ("who added it", state(canRemove: true, canReply: true, hasOwn: true), ProjectMailCommand.allCases),
            ("loading", ProjectMailThreadState(canRemove: true, canReply: true, hasOwn: true), [])
        ]

        for (name, state, offered) in cases {
            XCTAssertEqual(ProjectMailCommand.allCases.filter { $0.isOffered(state) }, offered, name)
        }
    }

    func testTheKeysThatFileFlagAndMarkMailDoNothing() {
        let state = state(canRemove: true, canReply: true, hasOwn: true)
        let dead: [MacKeyPress] = [
            MacKeyPress(.delete), MacKeyPress(.character("e")), MacKeyPress(.character("l")),
            MacKeyPress(.character("u"))
        ]

        for press in dead {
            XCTAssertNil(ProjectMailCommand.command(press, state: state), "\(press)")
        }
        XCTAssertEqual(ProjectMailCommand.command(MacKeyPress(.character("r")), state: state), .reply)
        XCTAssertEqual(
            ProjectMailCommand.command(MacKeyPress(.character("r"), isShift: true), state: state), .replyAll
        )
        XCTAssertEqual(ProjectMailCommand.command(MacKeyPress(.character("f")), state: state), .forward)
    }

    func testEveryReasonForAMissingTextHasItsSentence() {
        let sentences = Set(ProjectMailMissing.allCases.map(\.text))

        // Both reasons of a mailbox that is not connected are told alike.
        XCTAssertEqual(sentences.count, ProjectMailMissing.allCases.count - 1)
        XCTAssertNotEqual(
            ProjectMailConversation.takeOutMessage(others: true),
            ProjectMailConversation.takeOutMessage(others: false)
        )
    }

    // MARK: - Taking out
    func testTakingOutSendsNothingBeforeTheAnswer() async throws {
        let model = ScriptedProjectMailThreadScreenModel(
            state: state(canRemove: true, question: ProjectMailTakeOut(projectId: "p", projectName: "Cottage", others: true))
        )
        let models = ScriptedSpaceScreenModelFactory("s")
        models.projectMailThread = { _ in model }
        let page = try ShownPage(AnyView(
            ProjectMailConversation(projectId: "p", spaceId: "s", threadId: "t", models: models) {}
        ))

        await page.until { model.observations > 0 }

        XCTAssertFalse(model.actions.contains(.confirmTakeOut))
        page.close()
    }

    // MARK: - Keys of the list
    func testTheArrowsMoveThroughTheConversations() {
        let threads = [item("a"), item("b")]
        let cases: [(MacKeyPress, String?, String?)] = [
            (MacKeyPress(.downArrow), nil, "a"),
            (MacKeyPress(.downArrow), "a", "b"),
            (MacKeyPress(.downArrow), "b", "b"),
            (MacKeyPress(.upArrow), "b", "a"),
            (MacKeyPress(.character("e")), "a", nil)
        ]

        for (press, selected, next) in cases {
            XCTAssertEqual(ProjectMailPage.thread(after: press, from: selected, in: threads), next, "\(press)")
        }
    }

    // MARK: - Helpers
    private func state(
        canRemove: Bool = false, canReply: Bool = false, hasOwn: Bool = false, question: ProjectMailTakeOut? = nil
    ) -> ProjectMailThreadState {
        ProjectMailThreadState(
            phase: .content, canRemove: canRemove, canReply: canReply, hasOwn: hasOwn, question: question
        )
    }

    private func item(_ threadId: String) -> ProjectMailThreadItem {
        ProjectMailThreadItem(
            threadId: threadId, subject: threadId, senderName: "Ann", senderAddress: "ann@example.com",
            lastMessageAt: "2026-12-27T10:00:00.000Z"
        )
    }
}
