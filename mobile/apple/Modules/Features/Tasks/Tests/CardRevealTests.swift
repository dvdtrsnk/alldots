import CoreKit
import SwiftUI
import XCTest

@testable import TasksFeature

/// When and how the open card is scrolled above the keyboard: only when its bottom edge is under it.
final class CardRevealTests: XCTestCase {

    private struct CoverScenario {
        let name: String
        let edges: CardReveal.Edges
        let cardBottom: CGFloat
        let covered: Bool
    }

    private struct AnchorScenario {
        let name: String
        let card: CGRect
        let writing: CardReveal.Writing
        let anchor: UnitPoint?
    }

    private struct NotesScenario {
        let name: String
        let old: String?
        let new: String?
        let isEnd: Bool
    }

    /// A list between a navigation bar and a tab bar.
    private static let noKeyboard = CardReveal.Edges(listTop: 100, listBottom: 800, keyboardTop: 800)
    /// The keyboard over the end of the list and the tab bar.
    private static let keyboard = CardReveal.Edges(listTop: 100, listBottom: 800, keyboardTop: 500)
    /// A search bar that stands on the keyboard and ends the list above it.
    private static let searchBar = CardReveal.Edges(listTop: 100, listBottom: 440, keyboardTop: 500)

    private func card(from top: CGFloat = 0, to bottom: CGFloat) -> CGRect {
        CGRect(x: 16, y: top, width: 370, height: bottom - top)
    }

    func testACardIsCoveredOnlyWhenItsBottomIsUnderTheKeyboard() {
        let scenarios = [
            CoverScenario(name: "well above the keyboard", edges: Self.keyboard, cardBottom: 400, covered: false),
            CoverScenario(name: "ending at the keyboard", edges: Self.keyboard, cardBottom: 500, covered: false),
            CoverScenario(name: "one point under stays", edges: Self.keyboard, cardBottom: 501, covered: false),
            CoverScenario(name: "two points under", edges: Self.keyboard, cardBottom: 502, covered: true),
            CoverScenario(name: "far under the keyboard", edges: Self.keyboard, cardBottom: 780, covered: true),
            CoverScenario(name: "there without a keyboard", edges: Self.noKeyboard, cardBottom: 780, covered: false),
            CoverScenario(name: "under a bar on the keyboard", edges: Self.searchBar, cardBottom: 480, covered: true)
        ]
        for scenario in scenarios {
            XCTAssertEqual(scenario.edges.cover(card(to: scenario.cardBottom)), scenario.covered, scenario.name)
        }
    }

    func testTheListMakesRoomForWhatTheKeyboardCoversOfIt() {
        XCTAssertEqual(Self.noKeyboard.keyboardOverlap, 0)
        XCTAssertEqual(Self.keyboard.keyboardOverlap, 300)
        XCTAssertEqual(Self.searchBar.keyboardOverlap, 0, "The list already ends above the keyboard.")
    }

    func testACardThatFitsShowsAllOfItAndATallerOneTheEndThatIsWritten() {
        let fitting = card(from: 300, to: 700)
        let taller = card(from: 300, to: 701)
        let scenarios = [
            AnchorScenario(name: "fitting, title", card: fitting, writing: .title, anchor: .bottom),
            AnchorScenario(name: "fitting, end of the notes", card: fitting, writing: .notesEnd, anchor: .bottom),
            AnchorScenario(name: "fitting, within the notes", card: fitting, writing: .withinNotes, anchor: .bottom),
            AnchorScenario(name: "taller, title", card: taller, writing: .title, anchor: .top),
            AnchorScenario(name: "taller, end of the notes", card: taller, writing: .notesEnd, anchor: .bottom),
            AnchorScenario(name: "taller, within the notes", card: taller, writing: .withinNotes, anchor: nil)
        ]
        for scenario in scenarios {
            let anchor = Self.keyboard.anchor(for: scenario.card, writing: scenario.writing)
            XCTAssertEqual(anchor, scenario.anchor, scenario.name)
        }
    }

    func testTheOpenCardIsFoundByTheIdentityOfItsRowInTheList() {
        let grouped = CardReveal.rowId(of: .existing(TaskRow(id: "grouped", title: "A")), pinned: ["created"])
        let created = CardReveal.rowId(of: .existing(TaskRow(id: "created", title: "B")), pinned: ["created"])
        XCTAssertFalse(type(of: grouped) == AnyHashable.self, "The list finds the key only in its own type.")
        XCTAssertEqual(String(describing: grouped), #"item("grouped")"#, "The key of the reorderable row.")
        XCTAssertEqual(created as? String, "created")
        XCTAssertEqual(CardReveal.rowId(of: .new, pinned: ["created"]) as? String, TasksScreen.newCardId)
    }

    func testOnlyAChangeAtTheirEndCountsAsWritingTheEndOfTheNotes() {
        let scenarios = [
            NotesScenario(name: "the first letter", old: "", new: "a", isEnd: true),
            NotesScenario(name: "a letter added", old: "milk", new: "milky", isEnd: true),
            NotesScenario(name: "a line added", old: "milk", new: "milk\n", isEnd: true),
            NotesScenario(name: "the last letter deleted", old: "milk", new: "mil", isEnd: true),
            NotesScenario(name: "a letter put in between", old: "milk", new: "mailk", isEnd: false),
            NotesScenario(name: "the first letter deleted", old: "milk", new: "ilk", isEnd: false),
            NotesScenario(name: "the same notes", old: "milk", new: "milk", isEnd: false),
            NotesScenario(name: "the card opened", old: nil, new: "milk", isEnd: false),
            NotesScenario(name: "the card closed", old: "milk", new: nil, isEnd: false)
        ]
        for scenario in scenarios {
            let isEnd = CardReveal.changesNotesEnd(from: draft(scenario.old), to: draft(scenario.new))
            XCTAssertEqual(isEnd, scenario.isEnd, scenario.name)
        }
    }

    private func draft(_ notes: String?) -> TaskDraft? {
        notes.map { notes in
            var draft = TaskDraft(date: nil, projectId: nil)
            draft.notes = notes
            return draft
        }
    }
}
