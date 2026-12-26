import CoreKit
import Foundation
import XCTest

@testable import ItemMoves

private struct QuestionCase {

    let audience: ItemMoveAudience
    let item: String
    let project: String?
    let title: String
    let message: String
}

final class ItemMoveTextTests: XCTestCase {

    func testTheQuestionNamesWhoStartsOrStopsSeeingTheItem() {
        let cases: [QuestionCase] = [
            QuestionCase(
                audience: .othersSee, item: "Plan", project: "Home",
                title: "Move to Home?",
                message: "Everybody in the project Home will see \"Plan\"."
            ),
            QuestionCase(
                audience: .othersLose, item: "Plan", project: nil,
                title: "Take out of the project?",
                message: "The others will no longer see \"Plan\". It will be only yours."
            ),
            QuestionCase(
                audience: .othersLose, item: "Plan", project: "Mine",
                title: "Move to Mine?",
                message: "The others will no longer see \"Plan\". It will be only yours."
            ),
            QuestionCase(
                audience: .othersChange, item: "Plan", project: "Club",
                title: "Move to Club?",
                message: "The people of its present project will no longer see \"Plan\". "
                    + "Everybody in the project Club will."
            ),
            QuestionCase(
                audience: .othersSee, item: "", project: "Home",
                title: "Move to Home?",
                message: "Everybody in the project Home will see \"Untitled\"."
            )
        ]

        for expected in cases {
            let offered = offer(expected.audience, title: expected.item, project: expected.project)
            let text = ItemMoveText(ItemMoveView(offer: offered))

            XCTAssertEqual(text?.title, expected.title)
            XCTAssertEqual(text?.message, expected.message)
            XCTAssertEqual(text?.asks, true)
        }
    }

    func testEachContentAddsItsLineOnlyWhenItIsThere() {
        let question = "Everybody in the project Home will see \"Plan\"."
        let cases: [(ProjectSharingContents?, [String])] = [
            (nil, []),
            (ProjectSharingContents(), []),
            (contents(shared: ProjectSharedParts(subprojects: 2)), ["Its subprojects move with it."]),
            (contents(copied: ProjectCopiedParts(people: 2, companies: 1)), [copied(3)]),
            (contents(copied: ProjectCopiedParts(companies: 1)), [copied(1)]),
            (
                contents(copied: ProjectCopiedParts(healthRecords: 1)),
                [
                    "1 health record is shown whole, with documents and notes, also what you change in it later."
                ]
            ),
            (
                contents(copied: ProjectCopiedParts(healthRecords: 4)),
                [
                    "4 health records are shown whole, with documents and notes, also what you change in them later."
                ]
            ),
            (
                contents(shared: ProjectSharedParts(mailThreads: 1)),
                ["The others will read all messages of its mail with attachments, also those that come later."]
            ),
            (
                contents(shared: ProjectSharedParts(lockedEvents: 1)),
                ["Time and guests of an event from a calendar still change only in that calendar."]
            ),
            (
                contents(staysYours: ProjectKeptParts(links: [ProjectKeptLinks(databaseKey: "journal", count: 1)])),
                ["Your links to your diary and other private things stay only yours."]
            ),
            (
                contents(
                    shared: ProjectSharedParts(subprojects: 1, mailThreads: 1),
                    copied: ProjectCopiedParts(people: 1)
                ),
                [
                    "Its subprojects move with it.", copied(1),
                    "The others will read all messages of its mail with attachments, also those that come later."
                ]
            )
        ]

        for (contents, lines) in cases {
            let text = ItemMoveText(ItemMoveView(offer: offer(.othersSee, contents: contents)))

            XCTAssertEqual(text?.message, ([question] + lines).joined(separator: "\n"))
        }
    }

    func testEveryRefusalAndFailureSaysWhyItCouldNotBeMoved() {
        let refusals: [ItemMoveRefusal: String] = [
            .notFound: "This item or project is no longer available.",
            .readOnly: "You can only read this project.",
            .ownerRequired: "Only the owner of the project can take this out of it.",
            .projectShared: "A shared project cannot be put into another shared project.",
            .transferRunning: "The project is being moved right now. Try again in a moment.",
            .eventsNotSaved: "It could not be saved to your connected calendar yet: Boiler and Untitled event. "
                + "Change or delete the event, then move it again.",
            .calendarSignIn: "Waiting for a calendar account that needs you to sign in again: Boiler and "
                + "Untitled event. Do that in the settings, then move it again."
        ]
        XCTAssertEqual(refusals.count, ItemMoveRefusal.allCases.count)
        for (refusal, message) in refusals {
            let events = [BlockingEvent(id: "e1", name: "Boiler"), BlockingEvent(id: "e2")]
            assertNotice(ItemMoveView(refusal: refusal, events: events), "It could not be moved", message)
        }

        let failures: [(FailureKind, String)] = [
            (.unavailable, "failure.unavailable"),
            (.invalidData, "failure.invalidData"),
            (.unauthorized, "failure.unauthorized"),
            (.notFound, "failure.notFound"),
            (.rejected, "failure.rejected")
        ]
        for (failure, key) in failures {
            assertNotice(ItemMoveView(failure: failure), "It could not be moved", text(key, "en"))
        }
    }

    func testAPreparedMoveSaysThatItTakesAWhile() {
        assertNotice(
            ItemMoveView(preparing: true),
            "The move is being prepared",
            "It will be done in a while. You can go on working."
        )
    }

    func testTheFirstThatHoldsIsShownAndNothingWhileTheMoveIsOut() {
        let offered = offer(.othersSee)
        let all = ItemMoveView(offer: offered, preparing: true, refusal: .readOnly, failure: .rejected)

        XCTAssertNil(ItemMoveText(ItemMoveView(offer: offered, working: true, preparing: true)))
        XCTAssertNil(ItemMoveText(ItemMoveView(working: true, refusal: .readOnly)))
        XCTAssertNil(ItemMoveText(ItemMoveView()))
        XCTAssertEqual(ItemMoveText(all)?.asks, true)
        XCTAssertEqual(
            ItemMoveText(ItemMoveView(preparing: true, refusal: .readOnly, failure: .rejected))?.message,
            "You can only read this project."
        )
        XCTAssertEqual(
            ItemMoveText(ItemMoveView(preparing: true, failure: .rejected))?.message,
            text("failure.rejected", "en")
        )
    }

    func testEveryKeyHasATextInEnglishAndInCzech() {
        let keys = [
            "failure.invalidData", "failure.notFound", "failure.rejected", "failure.unauthorized",
            "failure.unavailable", "failure.unexpected", "itemMove.cancel", "itemMove.change %@ %@",
            "itemMove.confirm", "itemMove.copied %lld", "itemMove.failed", "itemMove.health %lld", "itemMove.links",
            "itemMove.locked", "itemMove.lose %@", "itemMove.mail", "itemMove.ok", "itemMove.preparing.message",
            "itemMove.preparing.title", "itemMove.refusal.notFound", "itemMove.refusal.ownerRequired",
            "itemMove.refusal.projectShared", "itemMove.refusal.readOnly", "itemMove.refusal.transferRunning",
            "itemMove.see %@ %@", "itemMove.subprojects", "itemMove.title.none", "itemMove.title.project %@",
            "itemMove.untitled", "itemMove.event.untitled", "itemMove.refusal.eventsNotSaved %@",
            "itemMove.refusal.calendarSignIn %@"
        ]

        for language in ["en", "cs"] {
            for key in keys {
                XCTAssertNotEqual(text(key, language), "MISSING", "\(key) has no text in \(language)")
            }
        }
    }

    // MARK: - Helpers
    private func offer(
        _ audience: ItemMoveAudience,
        title: String = "Plan",
        project: String? = "Home",
        contents: ProjectSharingContents? = nil
    ) -> ItemMoveOffer {
        ItemMoveOffer(
            itemId: "i1", title: title, projectId: project.map { _ in "p1" }, projectTitle: project,
            audience: audience, contents: contents
        )
    }

    private func contents(
        shared: ProjectSharedParts = ProjectSharedParts(),
        copied: ProjectCopiedParts = ProjectCopiedParts(),
        staysYours: ProjectKeptParts = ProjectKeptParts()
    ) -> ProjectSharingContents {
        ProjectSharingContents(shared: shared, copied: copied, staysYours: staysYours)
    }

    private func copied(_ count: Int) -> String {
        "People and companies (\(count)) are copied with everything you keep about them, also birthdays and your notes."
    }

    private func text(_ key: String, _ language: String) -> String {
        guard let path = Bundle.module.path(forResource: language, ofType: "lproj"),
            let bundle = Bundle(path: path)
        else { return "MISSING" }
        return bundle.localizedString(forKey: key, value: "MISSING", table: nil)
    }

    private func assertNotice(
        _ view: ItemMoveView, _ title: String, _ message: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let text = ItemMoveText(view)
        XCTAssertEqual(text?.title, title, file: file, line: line)
        XCTAssertEqual(text?.message, message, file: file, line: line)
        XCTAssertEqual(text?.asks, false, file: file, line: line)
    }
}
