import XCTest
@preconcurrency import SharedSDK
@testable import CoreKit

@MainActor
final class SharedProjectMailMappingTests: XCTestCase {

    func testListStateIsMappedFieldByField() {
        let item = SharedSDK.ProjectMailThreadItem(
            threadId: "th1", subject: "Offer", senderName: "Jan", senderAddress: "jan@example.com",
            lastMessageAt: "2026-12-20T10:00:00Z", preview: "Hello", messageCount: 2, hasAttachment: true,
            addedByName: "Eva", subprojectName: "Garden"
        )
        let state = SharedProjectMailScreenModel.state(
            SharedSDK.ProjectMailState(
                phase: .content, failure: SharedSDK.Failed(kind: nil), refreshing: true, loadingMore: true,
                hasMore: true, threads: [item]
            )
        )

        XCTAssertEqual(
            state,
            ProjectMailState(
                phase: .content, failure: Failed(kind: nil), refreshing: true, loadingMore: true, hasMore: true,
                threads: [
                    ProjectMailThreadItem(
                        threadId: "th1", subject: "Offer", senderName: "Jan", senderAddress: "jan@example.com",
                        lastMessageAt: "2026-12-20T10:00:00Z", preview: "Hello", messageCount: 2,
                        hasAttachment: true, addedByName: "Eva", subprojectName: "Garden"
                    )
                ]
            )
        )
    }

    func testListActionsAndEffect() {
        let open = SharedProjectMailScreenModel.action(.open(threadId: "th1")) as? SharedSDK.ProjectMailActionOpen
        XCTAssertEqual(open?.threadId, "th1")
        XCTAssertTrue(SharedProjectMailScreenModel.action(.retry) is SharedSDK.ProjectMailActionRetry)
        XCTAssertTrue(SharedProjectMailScreenModel.action(.refresh) is SharedSDK.ProjectMailActionRefresh)
        XCTAssertTrue(SharedProjectMailScreenModel.action(.loadMore) is SharedSDK.ProjectMailActionLoadMore)
        XCTAssertEqual(
            SharedProjectMailScreenModel.effect(
                SharedSDK.ProjectMailEffectOpenThread(threadId: "th1", spaceId: "s1")
            ),
            .openThread(threadId: "th1", spaceId: "s1")
        )
    }

    func testConversationActions() {
        let preview = SharedProjectMailThreadScreenModel.action(.preview(emailId: "e", attachmentId: "a"))
            as? SharedSDK.ProjectMailThreadActionPreview
        XCTAssertEqual(preview?.emailId, "e")
        XCTAssertEqual(preview?.attachmentId, "a")
        let takeOut = SharedProjectMailThreadScreenModel.action(.takeOut(projectId: "p1"))
            as? SharedSDK.ProjectMailThreadActionTakeOut
        XCTAssertEqual(takeOut?.projectId, "p1")
        let reply = SharedProjectMailThreadScreenModel.action(.reply(mode: .replyAll))
            as? SharedSDK.ProjectMailThreadActionReply
        XCTAssertEqual(reply?.mode, .replyAll)
        XCTAssertTrue(
            SharedProjectMailThreadScreenModel.action(.confirmTakeOut)
                is SharedSDK.ProjectMailThreadActionConfirmTakeOut
        )
    }

    func testConversationEffects() {
        XCTAssertEqual(SharedProjectMailThreadScreenModel.effect(SharedSDK.ProjectMailThreadEffectClose.shared), .close)
        XCTAssertEqual(
            SharedProjectMailThreadScreenModel.effect(
                SharedSDK.ProjectMailThreadEffectOpenTask(taskId: "t", spaceId: "s")
            ),
            .openTask(taskId: "t", spaceId: "s")
        )
    }

    func testEveryReasonForMissingTextIsMapped() {
        let kotlin: [SharedSDK.ProjectMailMissing] = [
            .pending, .mailboxUnavailable, .reauthorizationRequired, .messageNotFound, .providerUnreachable,
            .attachmentTooLarge
        ]
        XCTAssertEqual(kotlin.map(ProjectMailMissing.init), ProjectMailMissing.allCases)
    }

    func testAnswerToAProjectMessageGoesBothWays() {
        let start = MailComposeStart.projectReply(
            replyTo: SharedMailRef(spaceId: "s1", emailId: "e1"), mode: .reply, ownThreadId: "own"
        )
        XCTAssertEqual(MailComposeStart(start.shared), start)
    }

    func testRelatedRowsOfMailAndTheirEffect() {
        let related = SharedItemScreenModel.related(
            SharedSDK.RelatedView(
                databaseId: "d", databaseKey: "threads", name: "Mail", icon: nil, color: nil, count: 1,
                projectMail: SharedSDK.ProjectMailLine(spaceId: "s", projectId: "p", projectName: "Garden")
            )
        )
        XCTAssertEqual(related.projectMail, ProjectMailLine(spaceId: "s", projectId: "p", projectName: "Garden"))
        XCTAssertEqual(related.id, "d/p")
        XCTAssertEqual(
            SharedItemScreenModel.effect(SharedSDK.ItemEffectOpenProjectMail(projectId: "p", spaceId: "s")),
            .openProjectMail(projectId: "p", spaceId: "s")
        )
    }
}
