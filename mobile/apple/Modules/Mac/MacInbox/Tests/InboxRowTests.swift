import CoreKit
@testable import MacInbox
import MacKit
import XCTest

/// How the cards and the captured items read in the list, and what the keys mean.
final class InboxRowTests: XCTestCase {

    // MARK: - Sections
    func testTheRequestsOfSempStandOverTheCardsAndACapturedItemWithACardIsNotListedTwice() {
        let sections = InboxSection.sections(
            cards: [InboxSamples.task("a", itemId: "i1"), InboxSamples.approval("s"), InboxSamples.task("b")],
            filter: nil,
            captured: [
                JournalInboxItem(id: "i1", text: "In the stack", status: .proposed),
                JournalInboxItem(id: "i2", text: "Done", status: .confirmed),
                JournalInboxItem(id: "i3", text: "Waits", status: .waiting),
                JournalInboxItem(id: "i4", text: "Computes", status: .pending)
            ]
        )
        XCTAssertEqual(sections.map(\.kind), [.underWay, .approvals, .cards, .decided])
        XCTAssertEqual(
            sections.map { $0.rows.map(\.id) },
            [[.item("i4"), .item("i3")], [.card("s")], [.card("a"), .card("b")], [.item("i2")]]
        )
    }

    func testAFilterLeavesTheCapturedItemsOut() {
        let sections = InboxSection.sections(
            cards: [InboxSamples.task("a"), InboxSamples.approval("s")],
            filter: .approval,
            captured: [JournalInboxItem(id: "i", text: "Done")]
        )
        XCTAssertEqual(sections.flatMap(\.rows).map(\.id), [.card("s")])
    }

    // MARK: - Titles
    func testACardIsCalledByWhatItProposesElseByWhatItWasMadeFrom() {
        let file = InboxAttachment(id: "f", name: "receipt.jpg")
        XCTAssertEqual(InboxSamples.task("a", name: "Call Petr").title, "Call Petr")
        XCTAssertEqual(InboxSamples.task("a", text: "\n  first line \nsecond").title, "first line")
        XCTAssertEqual(InboxSamples.task("a", text: nil, attachments: [file]).title, "receipt.jpg")
        XCTAssertEqual(InboxSamples.task("a", text: nil).title, InboxCardType.task.title)
        XCTAssertEqual(InboxSamples.approval("s").title, "Weekly summary")
    }

    func testARowTellsWhatKeepsItsCardFromBeingApproved() {
        func mark(_ approvable: InboxApprovable, type: InboxCardType = .task, edited: Bool = false) -> InboxRow.Mark? {
            InboxRow(InboxCard(id: "a", type: type, approvable: approvable, edited: edited)).mark
        }
        XCTAssertEqual(mark(.computing), .computing)
        XCTAssertEqual(mark(.computeFailed), .problem)
        XCTAssertEqual(mark(.invalid), .problem)
        XCTAssertEqual(mark(.missingFields), .missing)
        XCTAssertNil(mark(.missingFields, type: .clarify))
        XCTAssertEqual(mark(.ready, edited: true), .edited)
        XCTAssertNil(mark(.ready))
    }

    func testSempGetsTheCapturedItemOfACardAndNoItemOfOneOnlyOnTheDevice() {
        XCTAssertEqual(InboxSamples.task("a", itemId: "i").sempTarget.itemId, "i")
        XCTAssertNil(InboxSamples.approval("s").sempTarget.itemId)
        XCTAssertEqual(JournalInboxItem(id: "i", status: .confirmed).sempTarget.itemId, "i")
        XCTAssertNil(JournalInboxItem(id: "i", status: .waiting).sempTarget.itemId)
    }

    // MARK: - Keys
    func testTheKeysOfTheInbox() {
        let keys: [(MacKeyPress, InboxCommand?)] = [
            (MacKeyPress(.character("j")), .move(1)), (MacKeyPress(.upArrow), .move(-1)),
            (MacKeyPress(.return), .process), (MacKeyPress(.delete), .discard),
            (MacKeyPress(.delete, isCommand: true), .discard), (MacKeyPress(.character("z")), .undo),
            (MacKeyPress(.character("z"), isCommand: true), .undo),
            (MacKeyPress(.character("z"), isShift: true, isCommand: true), nil),
            (MacKeyPress(.character("1")), .pickType(0)), (MacKeyPress(.character("9")), .pickType(8)),
            (MacKeyPress(.character("+")), .pickType(0)), (MacKeyPress(.character("ě")), .pickType(1)),
            (MacKeyPress(.space), .preview), (MacKeyPress(.character("e")), .edit), (MacKeyPress(.tab), nil),
            (MacKeyPress(.return, isCommand: true), nil), (MacKeyPress(.character("q")), nil)
        ]
        for (press, command) in keys { XCTAssertEqual(InboxCommand(press), command, "\(press)") }
    }

    func testAHeldKeyMovesAndNeverDecides() {
        XCTAssertEqual(InboxCommand(MacKeyPress(.downArrow, isRepeat: true))?.repeats, true)
        for key in [MacKeyPress.Key.return, .delete, .character("z")] {
            XCTAssertEqual(InboxCommand(MacKeyPress(key, isRepeat: true))?.repeats, false)
        }
    }

    // MARK: - Columns
    func testTheListGivesWayToTheCardAndThenTakesTurnsWithIt() {
        XCTAssertEqual(InboxColumns(width: 1000, listWidth: 330).list, 330)
        XCTAssertEqual(InboxColumns(width: 1000, listWidth: 900).list, 460)
        XCTAssertEqual(InboxColumns(width: 600, listWidth: 330).list, 270)
        XCTAssertNil(InboxColumns(width: 540, listWidth: 330).list)
    }
}
