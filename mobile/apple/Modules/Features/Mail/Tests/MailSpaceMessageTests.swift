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
    func testALinkNamesItsProjectAndSpaceAndOpensUntilTheSpaceDoesNotHaveTheProject() {
        let project = MailSpaceProjectRef(spaceId: "s1", projectId: "p1")
        let item = MailSpaceItem(kind: .project, spaceId: "s1", itemId: "p1")
        let unnamed = String(localized: "mail.space.project.unnamed", bundle: .module)
        let unavailable = String(localized: "mail.space.project.unavailable", bundle: .module)
        let cases: [(view: MailSpaceProjectView, title: String, item: MailSpaceItem?)] = [
            (
                MailSpaceProjectView(project: project, phase: .ready, projectName: "House", spaceName: "Family"),
                "House \u{00B7} Family", item
            ),
            (MailSpaceProjectView(project: project), unnamed, item),
            (
                MailSpaceProjectView(project: project, phase: .error, spaceName: "Family"),
                "\(unnamed) \u{00B7} Family", item
            ),
            (
                MailSpaceProjectView(project: project, phase: .unavailable, spaceName: "Family"),
                "\(unavailable) \u{00B7} Family", nil
            )
        ]
        for (view, title, item) in cases {
            XCTAssertEqual(view.title, title)
            XCTAssertEqual(view.item, item)
        }
    }

    // MARK: - List
    func testAListIsNarrowedByAProjectOfThePersonAndByOneOfASpace() {
        let linked = MailSpaceProjectView(project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"))
        XCTAssertFalse(MailThreadsState().isNarrowedToProject)
        XCTAssertTrue(MailThreadsState(projectId: "p1").isNarrowedToProject)
        XCTAssertTrue(MailThreadsState(spaceProject: linked).isNarrowedToProject)
    }
}
