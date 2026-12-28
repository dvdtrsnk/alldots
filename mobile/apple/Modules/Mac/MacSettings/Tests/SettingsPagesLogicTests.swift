import CoreKit
import MacKit
@testable import MacSettings
import XCTest

@MainActor
final class SettingsPagesLogicTests: XCTestCase {

    // MARK: - Sidebar
    func testAppBlockingHasARowWhileItsAppModuleIsOn() {
        let pages = { SettingsPlace.groups(appBlocking: $0).joined().map(\.page) }
        XCTAssertTrue(pages(true).contains(.appBlocking))
        XCTAssertFalse(pages(false).contains(.appBlocking))
        XCTAssertEqual(MacSettingsPage.internetAccount(id: "a").row, .internetAccounts)
        XCTAssertEqual(MacSettingsPage.trash.row, .trash)
    }

    // MARK: - Calendars
    func testTheCalendarOfASharedProjectSaysWhatCanBeSetThere() {
        let shared = CalendarRow(
            id: "c", name: "Chata", color: "#FF9500", group: .space, canRename: false, canDelete: false,
            spaceId: "s", canRecolor: false
        )
        XCTAssertNotEqual(shared.hint, CalendarRow(id: "o", name: "Own", color: "#FF9500").hint)
        XCTAssertNil(shared.providerName)
    }

    // MARK: - Trash
    func testSeveralRowsAreRestoredThroughAFreshSelectionOfTheModel() {
        let toggles: [TrashAction] = [.toggle(id: "a"), .toggle(id: "b"), .restoreSelected]
        XCTAssertEqual(TrashRestore.actions([], in: TrashState()), [])
        XCTAssertEqual(TrashRestore.actions(["a"], in: TrashState()), [.restore(id: "a")])
        XCTAssertEqual(TrashRestore.actions(["a", "b"], in: TrashState()), [.toggleSelecting] + toggles)
        XCTAssertEqual(
            TrashRestore.actions(["a", "b"], in: TrashState(selecting: true, selected: ["c"])),
            [.toggleSelecting, .toggleSelecting] + toggles
        )
    }

    func testARestoreSaysWhereTheItemWentAndWhatWasRefused() {
        XCTAssertEqual(TrashList.notice(restored: 1, refused: 0, databaseName: "Tasks"), "Restored to Tasks")
        XCTAssertEqual(TrashList.notice(restored: 3, refused: 0, databaseName: nil), "Restored: 3")
        XCTAssertEqual(TrashList.notice(restored: 1, refused: 2, databaseName: "Tasks"), "Restored: 1, not restored: 2")
    }

    func testTheTrashListsWhatItsTabShows() {
        let item = TrashItemRow(
            id: "i", title: "", databaseKey: "tasks", databaseName: "Tasks", deletedAt: "never", daysLeft: 3
        )
        let database = TrashDatabaseRow(id: "d", name: "Wines", itemCount: 4, archivedAt: "", daysLeft: nil)
        var state = TrashState(items: [item], databases: [database])
        XCTAssertEqual(TrashEntry.entries(of: state).map(\.title), ["Untitled"])
        XCTAssertEqual(TrashEntry.entries(of: state).map(\.detail), ["Tasks"])
        state.tab = .databases
        XCTAssertEqual(TrashEntry.entries(of: state).map(\.id), ["d"])

        state.items = [TrashItemRow(
            id: "i", title: "", databaseKey: "tasks", databaseName: "Tasks", deletedAt: "never", daysLeft: 3,
            projectName: "Chata"
        )]
        state.databases = [TrashDatabaseRow(
            id: "d", name: "Wines", itemCount: 4, archivedAt: "", daysLeft: nil, projectName: "Chata"
        )]
        state.tab = .items
        XCTAssertEqual(TrashEntry.entries(of: state).map(\.detail), ["Tasks · Chata"])
        state.tab = .databases
        XCTAssertTrue(TrashEntry.entries(of: state).allSatisfy { $0.detail.hasSuffix(" · Chata") })
        XCTAssertEqual(TrashEntry.entries(of: state).count, 1)
    }

    func testTheArrowsGoIntoTheTrashOfTheSettingsWindowAndBack() {
        var cursor = MacListCursor<String>()
        let press = { (key: MacKeyPress) in TrashList.crosses(key, cursor: &cursor, ids: ["a", "b"]) }
        XCTAssertFalse(press(MacKeyPress(.leftArrow)))
        XCTAssertFalse(press(MacKeyPress(.rightArrow, isCommand: true)))
        XCTAssertTrue(press(MacKeyPress(.rightArrow)))
        XCTAssertEqual(cursor.selected, ["a"])
        XCTAssertFalse(press(MacKeyPress(.rightArrow)))
        XCTAssertTrue(press(MacKeyPress(.leftArrow)))
        XCTAssertEqual(cursor.selected, [])
        XCTAssertFalse(TrashList.crosses(MacKeyPress(.rightArrow), cursor: &cursor, ids: []))
    }

    // MARK: - Names
    func testANameIsWrittenOnceItChangedAndNeverEmpty() {
        let cases: [(typed: String, change: CommittedTextField.Change?)] = [
            ("Work", nil), (" Work ", nil), ("  ", .restore), (" Home ", .write("Home"))
        ]
        for (typed, change) in cases {
            XCTAssertEqual(CommittedTextField.change(typed: typed, stored: "Work"), change, typed)
        }
    }

    // MARK: - Calendars
    func testDeletingACalendarSaysWhoIsToldAboutIt() {
        let words = { CalendarImpact(calendarId: "c", eventCount: $0, recipientCount: $1, cancellationCount: $2).words }
        XCTAssertEqual(words(0, 0, 0), "The calendar is empty; nothing else is deleted.")
        XCTAssertEqual(words(4, 0, 0), "Its events (4) are deleted too. Nobody is notified.")
        XCTAssertTrue(words(4, 2, 3).contains("(2) get cancellations (3)"))
    }

    // MARK: - Refusals
    func testARefusalIsToldOnceAndNotWhenAnotherOneIsDiscarded() {
        let change = { RefusedChange(id: $0, title: nil, kind: .changed, reason: .rejected) }
        let told = ToldRefusals()
        let status = { SyncStatusState(offline: false, waiting: 0, failed: $0.count, refused: $0) }
        XCTAssertNil(told.next(in: SyncStatusState(offline: false, waiting: 0, failed: 0, isKnown: false)))
        XCTAssertNil(told.next(in: status([change("a")])), "refused before the window opened")
        XCTAssertEqual(told.next(in: status([change("a"), change("b")]))?.id, "b")
        XCTAssertNil(told.next(in: status([change("a"), change("b")])))
        XCTAssertNil(told.next(in: status([change("b")])))
        // Two came while another window was in front; the first was discarded there.
        XCTAssertEqual(told.next(in: status([change("b"), change("d")]))?.id, "d")
        XCTAssertTrue(ToldRefusals.hasNew(in: [change("a"), change("b")], after: [change("a")]))
        XCTAssertFalse(ToldRefusals.hasNew(in: [change("a")], after: [change("a"), change("b")]))
    }

    // MARK: - Writes
    func testAWriteOutlivesThePageThatMadeItUntilItIsWritten() async throws {
        var model: ScriptedDevicesScreenModel? = ScriptedDevicesScreenModel(state: DevicesState(working: true))
        weak var held = model
        do {
            let store = ScreenStore(try XCTUnwrap(model))
            store.send(.confirm, keepingWhile: \.working)
        }
        model = nil
        await Task.yield()
        XCTAssertEqual(held?.actions, [.confirm])
        held?.publish(DevicesState())
        for _ in 0..<100 where held != nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNil(held)
    }
}
