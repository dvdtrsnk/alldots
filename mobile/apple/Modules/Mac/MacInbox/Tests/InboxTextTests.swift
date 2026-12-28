import CoreKit
@testable import MacInbox
import SwiftUI
import XCTest

/// The words and formats of the Inbox.
final class InboxTextTests: XCTestCase {

    // MARK: - Words
    func testEveryKindRiskProblemAndStatusHasItsOwnWords() {
        let types: [InboxCardType] = [
            .task, .event, .page, .journal, .project, .company, .person, .health, .file, .recording, .mcp,
            .invalid, .clarify, .transcriptEvent, .speaker, .approval, .unsupported
        ]
        assertWords(types.map(\.title))
        assertWords([InboxRiskLevel.irreversible, .outbound, .breaksLink, .write].map(\.title))
        assertWords([InboxProblem.edit, .decision, .undo, .recompute].map(\.title))
        let statuses: [JournalInboxStatus] = [
            .waiting, .pending, .failed, .needsClarification, .proposed, .confirmed, .rejected, .invalid
        ]
        assertWords(statuses.compactMap(\.title))
        XCTAssertNil(JournalInboxStatus.none.title)
        assertWords([InboxCardType.approval, .clarify, .task].map(\.approveTitle))
    }

    func testOnlyAnAddressTheAppOpensIsALink() {
        for (text, link) in [
            ("Viz https://x.cz/a", "https://x.cz/a"), ("petr@novak.cz", "mailto:petr@novak.cz"),
            ("file:///etc/passwd", nil), ("Viz ftp://x.cz/a", nil)
        ] {
            let links = InboxSourceView.linked(text).runs.compactMap(\.link?.absoluteString)
            XCTAssertEqual(links, link.map { [$0] } ?? [], text)
        }
    }

    func testAFieldAndAnOptionOfTheAppAreNamedByTheirKeysAndAServerLabelWins() {
        XCTAssertEqual(InboxField(key: "who", type: .choice).title, "Person")
        XCTAssertEqual(InboxField(key: "name", type: .text, label: "Název").title, "Název")
        XCTAssertEqual(InboxField(key: "unknownKey", type: .text).title, "unknownKey")
        XCTAssertEqual(InboxChoice(id: "start").title(in: "placement"), "Start")
        XCTAssertEqual(InboxChoice(id: nil, none: true).title(in: "project"), "None")
        XCTAssertEqual(InboxChoice(id: "mystery").title(in: "status"), "mystery")
        XCTAssertEqual(InboxChoice(id: UUID().uuidString).title(in: "project"), "…")
        XCTAssertEqual(InboxChoice(id: "p", label: "Jana Kovářová").avatarInitials, "JK")
    }

    func testACandidateTellsWhenItIsAndWhy() throws {
        let event = InboxChoice(id: "e", hint: "Office", date: "2026-10-16", timeFrom: "09:00", timeTo: "10:00")
        let detail = try XCTUnwrap(event.detail)
        XCTAssertTrue(detail.contains("2026") && detail.contains("–") && detail.hasSuffix(" · Office"), detail)
        XCTAssertNil(InboxChoice(id: "p").detail)
    }

    // MARK: - Dates
    func testARowSaysOnlyWhatIsNeededToKnowWhenItWasCaptured() throws {
        let now = try XCTUnwrap(IsoDay.date(from: "2026-12-22"))
        let czech = Locale(identifier: "cs_CZ")
        func brief(_ day: String?, _ time: String?) -> String? {
            InboxFormatting.brief(date: day, time: time, now: now, locale: czech)
        }
        XCTAssertEqual(brief("2026-12-22", "08:12"), "8:12")
        XCTAssertEqual(brief("2026-12-21", "08:12"), "\(inboxText("inbox.yesterday")) 8:12")
        let older = try XCTUnwrap(brief("2026-12-18", "08:12"))
        XCTAssertTrue(older.contains("18") && older.contains("12") && !older.contains("8:12"), older)
        XCTAssertEqual(brief(nil, "08:12"), "8:12")
        XCTAssertNil(brief(nil, nil))
    }

    // MARK: - Spaces
    func testWhatWasCreatedInASharedProjectIsNamedAndOffered() {
        func outcome(_ result: InboxResult) -> InboxDesk.Outcome {
            var outcome = InboxDesk.Outcome(id: "a", title: "a", isApproved: true, canOpen: false, canUndo: true)
            outcome.take(result)
            return outcome
        }
        let own = outcome(InboxResult(label: "Trip", databaseKey: "tasks", itemId: "t"))
        XCTAssertTrue(own.canOpen)
        XCTAssertNil(own.savedInSpace)
        for name in ["Family", nil] {
            let result = InboxResult(label: "Trip", databaseKey: "tasks", itemId: "t", spaceId: "s", spaceName: name)
            let shared = outcome(result)
            XCTAssertTrue(shared.canOpen)
            XCTAssertEqual(shared.savedInSpace, result.savedInSpaceText)
            XCTAssertTrue(result.savedInSpaceText.contains(name ?? "Trip"))
        }
    }

    func testWhySomethingOfASpaceStaysAsItIsHasWords() {
        assertWords([
            InboxItemChangeFailure(kind: .rejected, refusal: .cardInSpace).message,
            InboxItemChangeFailure(kind: .rejected, refusal: .cardEnteringSpace).message,
            InboxItemChangeFailure(kind: .rejected).message,
            InboxSpaceUndoText.changed(""), InboxSpaceUndoText.changed("Trip"), InboxSpaceUndoText.kept(["Trip", ""])
        ])
    }

    func testEveryRefusalAndTheOmittedValuesHaveWords() {
        assertWords(InboxSpaceRefusal.allCases.map(\.message))
        let destination = InboxDestination(
            target: InboxSpaceTarget(
                spaceId: "s", spaceName: "Cottage", project: ProjectRef(id: "p", title: "Cottage")
            ),
            omitted: ["People"],
            omitsUnnamed: true
        )
        XCTAssertTrue(destination.target.sharedText.contains("Cottage"))
        XCTAssertTrue(destination.omittedText?.contains("People") == true)
        XCTAssertNil(InboxDestination(target: destination.target).omittedText)
    }

    /// The catalog holds both languages, which the bundle of one test run does not show.
    func testTheWordsOfASharedProjectExistInEnglishAndCzech() throws {
        let cs = try XCTUnwrap(Bundle(path: XCTUnwrap(
            Bundle(for: InboxDesk.self).path(forResource: "cs", ofType: "lproj")
        )))
        let en = try XCTUnwrap(Bundle(path: XCTUnwrap(
            Bundle(for: InboxDesk.self).path(forResource: "en", ofType: "lproj")
        )))
        let keys = [
            "notFound", "notOwner", "projectUnavailable", "moduleOff", "notForSpace", "projectHasCompany", "cardChanged"
        ].map { "inbox.destination.refusal." + $0 } + ["inbox.destination.omitted", "inbox.destination.shared"]
        for key in keys {
            for bundle in [cs, en] {
                XCTAssertNotEqual(bundle.localizedString(forKey: key, value: nil, table: nil), key, key)
            }
        }
    }

    func testAValueOfACreatedItemIsWrittenAsItsKind() {
        let locale = Locale(identifier: "en_US")
        func text(_ content: FieldContent) -> String? { InboxFormatting.text(for: content, locale: locale) }
        for content: FieldContent in [.empty, .flag(false), .targets([]), .members([])] {
            XCTAssertNil(text(content), "\(content)")
        }
        XCTAssertEqual(text(.text("Call")), "Call")
        XCTAssertEqual(text(.link("alldots.app")), "alldots.app")
        XCTAssertEqual(text(.number(1234)), "1,234")
        XCTAssertNotNil(text(.flag(true)))
        XCTAssertNotEqual(text(.day("2026-12-24")), "2026-12-24")
        XCTAssertEqual(text(.day("someday")), "someday")
        XCTAssertEqual(text(.clock("24:00")), text(.clock("00:00")))
        XCTAssertNotEqual(text(.clock("24:00")), "24:00")
        XCTAssertEqual(text(.clock("later")), "later")
    }

    @MainActor
    func testARefusalWithoutADestinationIsShown() {
        func height(_ card: InboxCard) -> CGFloat {
            NSHostingView(rootView: InboxDestinationNotice(card: card).frame(width: 400)).fittingSize.height
        }
        XCTAssertEqual(height(InboxCard(id: "a", type: .task)), 0)
        XCTAssertGreaterThan(height(InboxCard(id: "a", type: .task, refusal: .notFound)), 0)
    }

    // MARK: - Helpers
    private func assertWords(_ words: [String], line: UInt = #line) {
        XCTAssertEqual(Set(words).count, words.count, line: line)
        XCTAssertFalse(words.contains { $0.hasPrefix("inbox.") }, "\(words)", line: line)
    }
}

/// The month the day of a field is picked in.
final class InboxMonthTests: XCTestCase {

    func testAMonthIsSixWeeksFromAMondayOn() throws {
        let date = try XCTUnwrap(IsoDay.date(from: "2026-12-22"))
        let days = InboxMonth.days(around: date).map(IsoDay.string(from:))
        XCTAssertEqual(days.count, 42)
        XCTAssertEqual(days.first, "2026-11-30")
        XCTAssertEqual(days.last, "2027-01-10")
        XCTAssertEqual(InboxMonth.weekdays.count, 7)
        XCTAssertEqual(InboxMonth.weekdays.first, InboxMonth.calendar.shortStandaloneWeekdaySymbols[1])
    }
}
