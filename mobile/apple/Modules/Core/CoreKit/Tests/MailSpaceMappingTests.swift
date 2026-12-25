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
            spaceId: nil, isShared: false, readOnly: false)
        let state = SharedMailThreadScreenModel.state(
            threadState(
                .content,
                space: threadSpace(
                    spaces: [SharedSDK.ShareSpace(id: "s1", name: "Family")],
                    link: link(.ready),
                    writingLink: true,
                    picker: SharedSDK.MailSpacePicker(
                        spaceId: "s1", projects: [project], projectsPhase: .ready, failure: failure(.notOwner)
                    ),
                    creatingTask: true,
                    taskForm: SharedSDK.MailSpaceTaskForm(suggestedName: "Offer", failure: failure(.notLinked)),
                    madeTask: SharedSDK.MailSpaceMadeTask(
                        item: SharedSDK.MailSpaceItem(kind: .task, spaceId: "s1", itemId: "k1"),
                        name: "Offer",
                        spaceName: "Family"
                    )
                )
            )
        ).space
        XCTAssertEqual(state.spaces, [CoreKit.ShareSpace(id: "s1", name: "Family")])
        XCTAssertEqual(state.link?.projectName, "House")
        XCTAssertTrue(state.writingLink)
        XCTAssertEqual(
            state.picker,
            CoreKit.MailSpacePicker(
                spaceId: "s1",
                projects: [CoreKit.ProjectRef(id: "p1", title: "House", ancestors: ["Home"])],
                projectsPhase: .ready,
                failure: CoreKit.MailSpaceFailure(kind: .rejected, refusal: .notOwner)
            )
        )
        XCTAssertTrue(state.creatingTask)
        XCTAssertEqual(
            state.taskForm,
            CoreKit.MailSpaceTaskForm(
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
            copied?.spaceCopy,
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
            failed?.spaceCopy,
            CoreKit.MailAttachmentCopy(
                phase: .failed,
                failure: CoreKit.MailSpaceFailure(kind: nil, unavailable: .attachmentTooLarge)
            )
        )
    }

    // MARK: - Actions
    @MainActor
    func testEveryActionOfTheLinkMapsToKotlin() throws {
        XCTAssertTrue(try spaceAction(.openPicker) is SharedSDK.MailThreadSpaceActionOpenPicker)
        XCTAssertTrue(try spaceAction(.closePicker) is SharedSDK.MailThreadSpaceActionClosePicker)
        XCTAssertTrue(try spaceAction(.unlink) is SharedSDK.MailThreadSpaceActionUnlink)
        XCTAssertTrue(try spaceAction(.openTaskForm) is SharedSDK.MailThreadSpaceActionOpenTaskForm)
        XCTAssertTrue(try spaceAction(.closeTaskForm) is SharedSDK.MailThreadSpaceActionCloseTaskForm)
        let choose = try spaceAction(.chooseSpace("s1")) as? SharedSDK.MailThreadSpaceActionChooseSpace
        XCTAssertEqual(choose?.spaceId, "s1")
        let link = try spaceAction(.link(projectId: "p1")) as? SharedSDK.MailThreadSpaceActionLink
        XCTAssertEqual(link?.projectId, "p1")
        for day in ["2026-12-24", nil] {
            let action = try spaceAction(.createTask(name: "Offer", day: day))
            let create = try XCTUnwrap(action as? SharedSDK.MailThreadSpaceActionCreateTask)
            XCTAssertEqual(create.name, "Offer")
            XCTAssertEqual(create.day, day)
        }
        let copy = try XCTUnwrap(
            SharedMailThreadScreenModel.action(.copyAttachment(emailId: "e1", attachmentId: "a1"))
                as? SharedSDK.MailThreadActionCopyAttachment
        )
        XCTAssertEqual(copy.emailId, "e1")
        XCTAssertEqual(copy.attachmentId, "a1")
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
        let message = messageItem(attachments: [attachmentItem(spaceCopy: copy)])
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
