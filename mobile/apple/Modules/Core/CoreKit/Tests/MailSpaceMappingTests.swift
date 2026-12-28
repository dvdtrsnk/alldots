import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the mappings of a thread's link to a project of a space, and of what is made there, between
/// Kotlin and Swift values with Kotlin values built here.
final class MailSpaceMappingTests: XCTestCase {

    // MARK: - Link
    @MainActor
    func testAThreadWithoutSpacesMapsToAnEmptyState() {
        XCTAssertEqual(SharedMailThreadScreenModel.state(threadState(.content)).space, MailThreadSpaceState())
    }

    func testALinkMapsItsNamesInEveryPhase() {
        let phases: [(SharedSDK.MailSpaceProjectPhase, CoreKit.MailSpaceProjectPhase)] = [
            (.loading, .loading), (.ready, .ready), (.unavailable, .unavailable), (.error, .error)
        ]
        for (kotlin, swift) in phases {
            XCTAssertEqual(
                CoreKit.MailSpaceProjectView(link(kotlin)),
                CoreKit.MailSpaceProjectView(
                    project: CoreKit.MailSpaceProjectRef(spaceId: "s1", projectId: "p1"),
                    phase: swift,
                    usable: swift != .unavailable,
                    projectName: "House",
                    spaceName: "Family"
                )
            )
        }
    }

    @MainActor
    func testTheSheetsAndTheMadeTaskMap() {
        let project = SharedSDK.ProjectRef(id: "p1", title: "House", color: nil, parentId: nil, ancestors: ["Home"],
            spaceId: "s1", isShared: true, readOnly: false, eventColor: nil)
        let preview = SharedSDK.MailSharePreview(
            messages: 4, attachments: 2, attachmentBytes: 5_000, attachmentsKnown: false
        )
        let state = SharedMailThreadScreenModel.state(
            threadState(
                .content,
                space: threadSpace(
                    canLink: true,
                    links: [link(.ready)],
                    suggested: link(.loading),
                    question: SharedSDK.MailShareQuestion(project: link(.ready), preview: preview),
                    writingLink: true,
                    picker: SharedSDK.MailSpacePicker(
                        projects: [project], projectsPhase: .ready, failure: failure(.notOwner)
                    ),
                    creatingTask: true,
                    taskForm: SharedSDK.MailSpaceTaskForm(
                        project: link(.ready), suggestedName: "Offer", failure: failure(.notLinked)
                    ),
                    madeTask: SharedSDK.MailSpaceMadeTask(
                        item: SharedSDK.MailSpaceItem(kind: .task, spaceId: "s1", itemId: "k1"),
                        name: "Offer",
                        spaceName: "Family"
                    )
                )
            )
        ).space
        XCTAssertTrue(state.canLink)
        XCTAssertEqual(state.links, [CoreKit.MailSpaceProjectView(link(.ready))])
        XCTAssertEqual(state.targets, state.links)
        XCTAssertEqual(state.suggested, CoreKit.MailSpaceProjectView(link(.loading)))
        XCTAssertEqual(
            state.question,
            CoreKit.MailShareQuestion(
                project: CoreKit.MailSpaceProjectView(link(.ready)),
                preview: CoreKit.MailSharePreview(
                    messages: 4, attachments: 2, attachmentBytes: 5_000, attachmentsKnown: false
                )
            )
        )
        let unread = SharedSDK.MailShareQuestion(project: link(.ready), preview: nil)
        XCTAssertNil(
            SharedMailThreadScreenModel.state(threadState(.content, space: threadSpace(question: unread)))
                .space.question?.preview
        )
        XCTAssertTrue(state.writingLink)
        XCTAssertEqual(
            state.picker,
            CoreKit.MailSpacePicker(
                projects: [CoreKit.ProjectRef(
                    id: "p1", title: "House", ancestors: ["Home"], spaceId: "s1", isShared: true
                )],
                projectsPhase: .ready,
                failure: CoreKit.MailSpaceFailure(kind: .rejected, refusal: .notOwner)
            )
        )
        XCTAssertTrue(state.creatingTask)
        XCTAssertEqual(
            state.taskForm,
            CoreKit.MailSpaceTaskForm(
                project: CoreKit.MailSpaceProjectView(link(.ready)),
                suggestedName: "Offer",
                failure: CoreKit.MailSpaceFailure(kind: .rejected, refusal: .notLinked)
            )
        )
        XCTAssertEqual(
            state.madeTask,
            CoreKit.MailSpaceMadeTask(
                item: CoreKit.MailSpaceItem(kind: .task, spaceId: "s1", itemId: "k1"),
                name: "Offer",
                spaceName: "Family"
            )
        )
    }

    @MainActor
    func testAWriteWithoutASheetMapsWhyItFailed() {
        let space = threadSpace(failure: failure(.projectUnavailable))
        XCTAssertEqual(
            SharedMailThreadScreenModel.state(threadState(.content, space: space)).space.failure,
            CoreKit.MailSpaceFailure(kind: .rejected, refusal: .projectUnavailable)
        )
    }

    @MainActor
    func testTheListMapsTheProjectWhoseLinkedThreadsItHolds() {
        XCTAssertNil(SharedMailThreadsScreenModel.state(threadsState(.content)).spaceProject)
        XCTAssertEqual(
            SharedMailThreadsScreenModel.state(threadsState(.content, spaceProject: link(.ready))).spaceProject,
            CoreKit.MailSpaceProjectView(link(.ready))
        )
        let start = CoreKit.MailListStart(
            spaceProject: CoreKit.MailSpaceProjectRef(spaceId: "s1", projectId: "p1")
        )
        XCTAssertEqual(CoreKit.MailListStart(start.shared), start)
        XCTAssertNil(CoreKit.MailListStart(CoreKit.MailListStart().shared).spaceProject)
    }

    // MARK: - Failures
    func testEveryReasonTheServerRefusesForMapsToItsSwiftValue() {
        let reasons: [(SharedSDK.MailSpaceRefusal, CoreKit.MailSpaceRefusal)] = [
            (.notFound, .notFound),
            (.notOwner, .notOwner),
            (.projectUnavailable, .projectUnavailable),
            (.notLinked, .notLinked),
            (.linkChanged, .linkChanged)
        ]
        XCTAssertEqual(reasons.count, CoreKit.MailSpaceRefusal.allCases.count)
        for (kotlin, swift) in reasons {
            XCTAssertEqual(kotlin.refusal, swift)
        }
    }

    // MARK: - Attachments
    @MainActor
    func testTheCopyOfAnAttachmentMapsApartFromItsSave() {
        let copied = attachment(
            SharedSDK.MailAttachmentCopy(
                phase: .saved, item: SharedSDK.MailSpaceItem(kind: .file, spaceId: "s1", itemId: "f1"), failure: nil
            )
        )
        XCTAssertEqual(copied?.savePhase, .idle)
        XCTAssertNil(copied?.fileItemId)
        XCTAssertEqual(
            copied?.spaceCopies[CoreKit.MailSpaceProjectRef(spaceId: "s1", projectId: "p1")],
            CoreKit.MailAttachmentCopy(
                phase: .saved, item: CoreKit.MailSpaceItem(kind: .file, spaceId: "s1", itemId: "f1")
            )
        )
        let failed = attachment(
            SharedSDK.MailAttachmentCopy(
                phase: .failed,
                item: nil,
                failure: SharedSDK.MailSpaceFailure(kind: nil, refusal: nil, unavailable: .attachmentTooLarge)
            )
        )
        XCTAssertEqual(
            failed?.spaceCopies[CoreKit.MailSpaceProjectRef(spaceId: "s1", projectId: "p1")],
            CoreKit.MailAttachmentCopy(
                phase: .failed,
                failure: CoreKit.MailSpaceFailure(kind: nil, unavailable: .attachmentTooLarge)
            )
        )
    }

    // MARK: - Actions
    @MainActor
    func testEveryActionOfTheLinkMapsToKotlin() throws {
        let project = CoreKit.MailSpaceProjectRef(spaceId: "s1", projectId: "p1")
        XCTAssertTrue(try spaceAction(.openPicker) is SharedSDK.MailThreadSpaceActionOpenPicker)
        XCTAssertTrue(try spaceAction(.retryProjects) is SharedSDK.MailThreadSpaceActionRetryProjects)
        XCTAssertTrue(try spaceAction(.closePicker) is SharedSDK.MailThreadSpaceActionClosePicker)
        XCTAssertTrue(try spaceAction(.confirmLink) is SharedSDK.MailThreadSpaceActionConfirmLink)
        XCTAssertTrue(try spaceAction(.dismissLink) is SharedSDK.MailThreadSpaceActionDismissLink)
        XCTAssertTrue(try spaceAction(.closeTaskForm) is SharedSDK.MailThreadSpaceActionCloseTaskForm)
        let unlink = try XCTUnwrap(
            try spaceAction(.unlink(project)) as? SharedSDK.MailThreadSpaceActionUnlink
        )
        XCTAssertEqual(CoreKit.MailSpaceProjectRef(unlink.project), project)
        let form = try XCTUnwrap(
            try spaceAction(.openTaskForm(project)) as? SharedSDK.MailThreadSpaceActionOpenTaskForm
        )
        XCTAssertEqual(CoreKit.MailSpaceProjectRef(form.project), project)
        let link = try spaceAction(.link(spaceId: "s1", projectId: "p1")) as? SharedSDK.MailThreadSpaceActionLink
        XCTAssertEqual(link?.spaceId, "s1")
        XCTAssertEqual(link?.projectId, "p1")
        for day in ["2026-12-24", nil] {
            let action = try spaceAction(.createTask(name: "Offer", day: day))
            let create = try XCTUnwrap(action as? SharedSDK.MailThreadSpaceActionCreateTask)
            XCTAssertEqual(create.name, "Offer")
            XCTAssertEqual(create.day, day)
        }
        let copy = try XCTUnwrap(
            SharedMailThreadScreenModel.action(
                .copyAttachment(emailId: "e1", attachmentId: "a1", project: project)
            ) as? SharedSDK.MailThreadActionCopyAttachment
        )
        XCTAssertEqual(copy.emailId, "e1")
        XCTAssertEqual(copy.attachmentId, "a1")
        XCTAssertEqual(CoreKit.MailSpaceProjectRef(copy.project), project)
    }

    @MainActor
    func testEveryKindOfItemOpensInItsSpace() throws {
        for kind in [CoreKit.MailSpaceItemKind.project, .task, .file] {
            let item = CoreKit.MailSpaceItem(kind: kind, spaceId: "s1", itemId: "i1")
            let target = try XCTUnwrap(
                SharedMailThreadScreenModel.sharedTarget(.inSpace(item)) as? SharedSDK.MailThreadTargetInSpace
            )
            XCTAssertEqual(CoreKit.MailSpaceItem(target.item), item)
            let effect = SharedSDK.MailThreadEffectOpenInSpace(item: target.item)
            XCTAssertEqual(SharedMailThreadScreenModel.effect(effect), .openInSpace(item))
        }
    }
}

// MARK: - Helpers
private extension MailSpaceMappingTests {

    func link(_ phase: SharedSDK.MailSpaceProjectPhase) -> SharedSDK.MailSpaceProjectView {
        SharedSDK.MailSpaceProjectView(
            project: SharedSDK.MailSpaceProjectRef(spaceId: "s1", projectId: "p1"),
            phase: phase,
            projectName: "House",
            spaceName: "Family"
        )
    }

    func failure(_ refusal: SharedSDK.MailSpaceRefusal) -> SharedSDK.MailSpaceFailure {
        SharedSDK.MailSpaceFailure(kind: .rejected, refusal: refusal, unavailable: nil)
    }

    @MainActor
    func attachment(_ copy: SharedSDK.MailAttachmentCopy) -> CoreKit.MailAttachmentItem? {
        let project = SharedSDK.MailSpaceProjectRef(spaceId: "s1", projectId: "p1")
        let message = messageItem(attachments: [attachmentItem(spaceCopies: [project: copy])])
        return SharedMailThreadScreenModel.state(threadState(.content, messages: [message])).messages.first?
            .attachments.first
    }

    @MainActor
    func spaceAction(_ action: CoreKit.MailThreadSpaceAction) throws -> any SharedSDK.MailThreadSpaceAction {
        let mapped = try XCTUnwrap(
            SharedMailThreadScreenModel.action(.space(action)) as? SharedSDK.MailThreadActionSpace
        )
        return mapped.action
    }
}
