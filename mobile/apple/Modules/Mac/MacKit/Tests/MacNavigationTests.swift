import AppKit
import CoreKit
@testable import MacKit
import XCTest

@MainActor
final class MacNavigationTests: XCTestCase {

    func testAPressWithoutAnEventOfItsOwnDoesNotTakeTheKeysOfTheOneBefore() throws {
        let shortcut = try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 100, windowNumber: 0, context: nil,
            characters: "[", charactersIgnoringModifiers: "[", isARepeat: false, keyCode: 33
        ))
        XCTAssertEqual(MacDisposition.modifiers(of: shortcut, at: 100.05, held: []), .command)
        XCTAssertEqual(MacDisposition.modifiers(of: shortcut, at: 102, held: []), [])
        XCTAssertEqual(MacDisposition.modifiers(of: shortcut, at: 102, held: .option), .option)
        XCTAssertEqual(MacDisposition.modifiers(of: nil, at: 102, held: .command), .command)
    }

    func testEveryPageComesBackFromWhatATabStores() throws {
        let pages: [MacDestination] = [
            .start, .inbox, .journal(), .journal(JournalPageRef(kind: .week, period: "2026-W42")),
            .calendar(MacCalendarPlace(day: "2026-12-21", mode: .month, selectedItemId: "e", isSearching: true)),
            .tasks(TasksStart(tab: .all, hideDone: true, projectId: "p", includeSubprojects: false)),
            .item(kind: .event, id: "e"), .allProjects,
            .collection(.ofItem(databaseKey: "files", relationKey: "project", itemId: "p", includeSubprojects: true)),
            .collection(.matching(databaseKey: nil, databaseId: "d", filterJson: "{}", subtreeOf: "p")),
            .collectionItem(id: "i", databaseKey: nil), .note(itemId: "n", trail: ["A", "B"], focusTitle: true),
            .mail(MailListStart(box: .flagged, folderId: "f"), title: "Folder"),
            .mailCompose(.reply(sourceEmailId: "s", mailboxId: "m", mode: .replyAll)),
            .semp(.item(inboxItemId: "i", title: "T", meta: nil)), .semp(.run(id: "r", messageId: nil)),
            .sleep(night: "2026-12-21"), .settings(.internetAccount(id: "a")), .pending(.finance)
        ]
        for page in pages {
            let stored = try JSONEncoder().encode(page)
            XCTAssertEqual(try JSONDecoder().decode(MacDestination.self, from: stored), page)
        }
    }

    func testTheModifierKeysOfAClickSayWhereItOpens() {
        let expected: [(NSEvent.ModifierFlags, MacDisposition?)] = [
            ([], nil), (.shift, nil), (.command, .backgroundTab), ([.command, .shift], .newTab), (.option, .peek),
            (.capsLock, nil)
        ]
        for (modifiers, disposition) in expected {
            XCTAssertEqual(MacDisposition(modifiers: modifiers), disposition, "\(modifiers)")
        }
    }

    func testAnItemOpensAsTheIPhoneAppOpensItemsOfItsDatabase() {
        let expected: [(String?, MacDestination, MacDisposition)] = [
            ("tasks", .item(kind: .task, id: "i"), .peek),
            ("events", .item(kind: .event, id: "i"), .peek),
            ("projects", .project(id: "i"), .current),
            ("people", .collectionItem(id: "i", databaseKey: "people"), .current),
            (nil, .collectionItem(id: "i", databaseKey: nil), .current),
            ("companies", .collectionItem(id: "i", databaseKey: "companies"), .peek)
        ]
        for (database, page, disposition) in expected {
            let item = MacDestination.item(id: "i", databaseKey: database)
            XCTAssertEqual(item, page)
            XCTAssertEqual(item.naturalDisposition, disposition, database ?? "unknown")
        }
    }

    func testANavigatorKeepsItsShellAliveNoLongerThanTheWindowDoes() {
        var shell: RecordingMacNavigator? = RecordingMacNavigator()
        weak var released = shell
        let navigator = shell?.navigator
        navigator?.open(.inbox)
        XCTAssertEqual(shell?.calls, [.open(.inbox, .current)])
        shell = nil
        XCTAssertNil(released)
        navigator?.open(.habits)
    }
}
