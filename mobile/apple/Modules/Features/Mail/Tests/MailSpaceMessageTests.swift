import CoreKit
import XCTest

@testable import MailFeature

final class MailSpaceMessageTests: XCTestCase {

    // MARK: - Failures
    func testEveryReasonTheServerRefusesForHasItsOwnText() {
        let messages = MailSpaceRefusal.allCases.map(\.message)
        for (reason, message) in zip(MailSpaceRefusal.allCases, messages) {
            XCTAssertFalse(message.isEmpty, "\(reason)")
            XCTAssertFalse(message.hasPrefix("mail.space."), "\(reason) has no catalog entry")
        }
        XCTAssertEqual(Set(messages).count, messages.count)
    }

    func testAFailureSaysTheReasonTheServerNamedElseTheUsualMessage() {
        XCTAssertEqual(
            MailSpaceFailure(kind: .rejected, refusal: .notOwner).message,
            MailSpaceRefusal.notOwner.message
        )
        XCTAssertEqual(
            MailSpaceFailure(kind: .unavailable, unavailable: .attachmentTooLarge).message,
            MailContentUnavailable.attachmentTooLarge.message
        )
        for kind in [FailureKind.unavailable, nil] {
            XCTAssertEqual(MailSpaceFailure(kind: kind).message, FailureKind.message(for: kind))
        }
    }

    // MARK: - Names
    func testALinkIsNamedByItsProjectAndBelowTheRootByBothAndOpensUntilTheProjectIsGone() {
        let project = MailSpaceProjectRef(spaceId: "s1", projectId: "p1")
        let item = MailSpaceItem(kind: .project, spaceId: "s1", itemId: "p1")
        let unnamed = String(localized: "mail.space.project.unnamed", bundle: .module)
        let unavailable = String(localized: "mail.space.project.unavailable", bundle: .module)
        func view(
            _ phase: MailSpaceProjectPhase = .ready,
            name: String? = nil,
            root: String? = nil
        ) -> MailSpaceProjectView {
            MailSpaceProjectView(
                project: project,
                phase: phase,
                usable: phase != .unavailable,
                projectName: name,
                spaceName: root
            )
        }
        let cases: [(view: MailSpaceProjectView, title: String, isRoot: Bool, item: MailSpaceItem?)] = [
            (view(name: "Home", root: "Home"), "Home", true, item),
            (view(name: "Kitchen", root: "Home"), "Home > Kitchen", false, item),
            (view(name: "Kitchen"), "Kitchen", false, item),
            (view(.loading), unnamed, false, item),
            (view(.error, root: "Home"), "Home > \(unnamed)", false, item),
            (view(.unavailable, root: "Home"), "Home > \(unavailable)", false, nil),
            (view(.unavailable, name: "Home", root: "Home"), unavailable, true, nil)
        ]
        for (view, title, isRoot, item) in cases {
            XCTAssertEqual(view.title, title)
            XCTAssertEqual(view.isRoot, isRoot, title)
            XCTAssertEqual(view.item, item, title)
            let linked = view.usable
                ? "Added to \(title)"
                : String(localized: "mail.space.linked.unavailable", bundle: .module)
            XCTAssertEqual(view.accessibilityText, linked)
        }
    }

    // MARK: - Question
    func testTheQuestionNamesTheProjectAndCountsOnlyWhatWasRead() {
        let project = MailSpaceProjectView(
            project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"),
            phase: .ready,
            projectName: "House",
            spaceName: "Family"
        )
        let message = String(localized: "mail.space.confirm.message", bundle: .module)
        let more = String(localized: "mail.space.confirm.more", bundle: .module)
        let unread = MailShareQuestion(project: project)
        XCTAssertTrue(unread.title.contains(project.title))
        XCTAssertEqual(unread.message, message)

        let texts = MailShareQuestion(
            project: project,
            preview: MailSharePreview(messages: 2, attachments: 0, attachmentBytes: 0, attachmentsKnown: true)
        )
        XCTAssertEqual(
            texts.message,
            message + "\n" + String(localized: "mail.space.confirm.messages \(2)", bundle: .module)
        )

        let partly = MailShareQuestion(
            project: project,
            preview: MailSharePreview(messages: 2, attachments: 1, attachmentBytes: 5_000, attachmentsKnown: false)
        )
        XCTAssertTrue(partly.message.contains(MailFormatting.fileSize(5_000)))
        XCTAssertTrue(partly.message.hasSuffix(more))
        XCTAssertFalse(partly.message.contains("mail.space."))
    }

    // MARK: - List
    func testAListIsNarrowedByAProjectOfThePersonAndByOneOfASpace() {
        let linked = MailSpaceProjectView(project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"))
        XCTAssertFalse(MailThreadsState().isNarrowedToProject)
        XCTAssertTrue(MailThreadsState(projectId: "p1").isNarrowedToProject)
        XCTAssertTrue(MailThreadsState(spaceProject: linked).isNarrowedToProject)
    }
}
