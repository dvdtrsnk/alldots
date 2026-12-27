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

    func testEveryPhaseOfBothScreensIsMapped() {
        let list: [(SharedSDK.ProjectMailPhase, CoreKit.ProjectMailPhase)] = [
            (.loading, .loading), (.content, .content), (.empty, .empty), (.error, .error)
        ]
        for (kotlin, native) in list {
            let state = SharedSDK.ProjectMailState(
                phase: kotlin, failure: nil, refreshing: false, loadingMore: false, hasMore: false, threads: []
            )
            XCTAssertEqual(SharedProjectMailScreenModel.state(state), ProjectMailState(phase: native))
        }
        let conversation: [(SharedSDK.ProjectMailThreadPhase, CoreKit.ProjectMailThreadPhase)] = [
            (.loading, .loading), (.content, .content), (.error, .error)
        ]
        for (kotlin, native) in conversation {
            XCTAssertEqual(
                SharedProjectMailThreadScreenModel.state(conversationState(phase: kotlin)).phase, native
            )
        }
    }

    func testConversationStateIsMappedFieldByField() {
        let message = messageItem()
        let task = SharedSDK.MailTaskItem(
            id: "k1", name: "Send", date: "2026-12-23", done: true,
            project: SharedSDK.MailLinkedValue(text: "Garden", link: nil), peopleNames: ["Jan"], peopleLink: nil
        )
        let target = SharedSDK.SempTarget(
            kind: .mail, title: "Offer", meta: nil, itemId: "i1", databaseId: "d1", mailThreadId: nil, runId: nil,
            spaceId: "s1"
        )

        let state = SharedProjectMailThreadScreenModel.state(
            SharedSDK.ProjectMailThreadState(
                phase: .content, failure: .unavailable, refreshing: true, subject: "Offer",
                projects: [SharedSDK.ProjectMailProject(id: "p1", name: "Garden")], addedBy: ["Eva"],
                messages: [message], tasks: [task], canEdit: true, canRemove: true, canReply: true, hasOwn: true,
                creatingTask: true,
                takeOutFrom: [SharedSDK.ProjectMailProject(id: "p2", name: "Cottage")],
                question: SharedSDK.ProjectMailTakeOut(projectId: "p1", projectName: "Garden", others: true),
                takingOut: true, actionFailed: true, sempTarget: target
            )
        )

        XCTAssertEqual(
            state,
            ProjectMailThreadState(
                phase: .content, failure: .unavailable, refreshing: true, subject: "Offer",
                projects: [ProjectMailProject(id: "p1", name: "Garden")], addedBy: ["Eva"],
                messages: [SharedMailThreadScreenModel.message(message)],
                tasks: [SharedMailThreadScreenModel.task(task)],
                canEdit: true, canRemove: true, canReply: true, hasOwn: true, creatingTask: true,
                takeOutFrom: [ProjectMailProject(id: "p2", name: "Cottage")],
                question: ProjectMailTakeOut(projectId: "p1", projectName: "Garden", others: true),
                takingOut: true, actionFailed: true,
                sempTarget: CoreKit.SempTarget(
                    kind: .mail, title: "Offer", itemId: "i1", databaseId: "d1", spaceId: "s1"
                )
            )
        )
        XCTAssertEqual(
            SharedProjectMailThreadScreenModel.state(conversationState(phase: .loading)), ProjectMailThreadState()
        )
    }

    func testEveryConversationActionIsMapped() {
        let actions: [(CoreKit.ProjectMailThreadAction, any SharedSDK.ProjectMailThreadAction)] = [
            (.retry, SharedSDK.ProjectMailThreadActionRetry.shared),
            (.refresh, SharedSDK.ProjectMailThreadActionRefresh.shared),
            (.toggleMessage(emailId: "e"), SharedSDK.ProjectMailThreadActionToggleMessage(emailId: "e")),
            (.showImages(emailId: "e"), SharedSDK.ProjectMailThreadActionShowImages(emailId: "e")),
            (
                .preview(emailId: "e", attachmentId: "a"),
                SharedSDK.ProjectMailThreadActionPreview(emailId: "e", attachmentId: "a")
            ),
            (
                .saveAttachment(emailId: "e", attachmentId: "a"),
                SharedSDK.ProjectMailThreadActionSaveAttachment(emailId: "e", attachmentId: "a")
            ),
            (.open(fileItemId: "f"), SharedSDK.ProjectMailThreadActionOpen(fileItemId: "f")),
            (.addTask, SharedSDK.ProjectMailThreadActionAddTask.shared),
            (.openTask(taskId: "t"), SharedSDK.ProjectMailThreadActionOpenTask(taskId: "t")),
            (.reply(mode: .replyAll), SharedSDK.ProjectMailThreadActionReply(mode: .replyAll)),
            (.openOwn, SharedSDK.ProjectMailThreadActionOpenOwn.shared),
            (.takeOut(projectId: "p"), SharedSDK.ProjectMailThreadActionTakeOut(projectId: "p")),
            (.takeOut(projectId: nil), SharedSDK.ProjectMailThreadActionTakeOut(projectId: nil)),
            (.confirmTakeOut, SharedSDK.ProjectMailThreadActionConfirmTakeOut.shared),
            (.dismissTakeOut, SharedSDK.ProjectMailThreadActionDismissTakeOut.shared),
            (.dismissFailure, SharedSDK.ProjectMailThreadActionDismissFailure.shared)
        ]
        for (native, kotlin) in actions {
            XCTAssertEqual(
                SharedProjectMailThreadScreenModel.action(native) as? NSObject, kotlin as? NSObject, "\(native)"
            )
        }
    }

    func testConversationEffects() {
        XCTAssertEqual(SharedProjectMailThreadScreenModel.effect(SharedSDK.ProjectMailThreadEffectClose.shared), .close)
        XCTAssertEqual(
            SharedProjectMailThreadScreenModel.effect(
                SharedSDK.ProjectMailThreadEffectOpenTask(taskId: "t", spaceId: "s")
            ),
            .openTask(taskId: "t", spaceId: "s")
        )
        let bytes = SharedSDK.KotlinByteArray(size: 2)
        bytes.set(index: 0, value: 4)
        bytes.set(index: 1, value: 2)
        let start = MailComposeStart.projectReply(
            replyTo: SharedMailRef(spaceId: "s", emailId: "e"), mode: .reply, ownThreadId: nil
        )
        let effects: [(any SharedSDK.ProjectMailThreadEffect, CoreKit.ProjectMailThreadEffect)] = [
            (
                SharedSDK.ProjectMailThreadEffectPreview(filename: "a.pdf", contentType: "a/b", bytes: bytes),
                .preview(filename: "a.pdf", contentType: "a/b", data: Data([4, 2]))
            ),
            (
                SharedSDK.ProjectMailThreadEffectOpenFile(fileItemId: "f", spaceId: "s"),
                .openFile(fileItemId: "f", spaceId: "s")
            ),
            (SharedSDK.ProjectMailThreadEffectCompose(start: start.shared), .compose(start)),
            (SharedSDK.ProjectMailThreadEffectOpenOwnThread(threadId: "own"), .openOwnThread(threadId: "own"))
        ]
        for (kotlin, native) in effects {
            XCTAssertEqual(SharedProjectMailThreadScreenModel.effect(kotlin), native)
        }
    }

    func testEveryReasonForMissingTextIsMapped() {
        let kotlin: [SharedSDK.ProjectMailMissing] = [
            .pending, .mailboxUnavailable, .reauthorizationRequired, .messageNotFound, .providerUnreachable,
            .attachmentTooLarge
        ]
        XCTAssertEqual(kotlin.map(ProjectMailMissing.init), ProjectMailMissing.allCases)
    }

    func testMessageCarriesItsMissingReason() {
        let mapped = SharedMailThreadScreenModel.message(messageItem(missing: .mailboxUnavailable))
        XCTAssertEqual(mapped.missing, .mailboxUnavailable)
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

// MARK: - Kotlin values
private func conversationState(phase: SharedSDK.ProjectMailThreadPhase) -> SharedSDK.ProjectMailThreadState {
    SharedSDK.ProjectMailThreadState(
        phase: phase, failure: nil, refreshing: false, subject: "", projects: [], addedBy: [], messages: [],
        tasks: [], canEdit: false, canRemove: false, canReply: false, hasOwn: false, creatingTask: false,
        takeOutFrom: [], question: nil, takingOut: false, actionFailed: false, sempTarget: nil
    )
}
