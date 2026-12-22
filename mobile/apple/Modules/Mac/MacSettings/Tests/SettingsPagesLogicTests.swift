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
    func testTheSettingsFollowANewCalendarToTheIdTheServerGivesIt() {
        let work = CalendarRow(id: "work", name: "Work", color: "#007AFF")
        let holidays = CalendarRow(id: "h", name: "Holidays", color: "#007AFF", group: .subscription)
        let added = CalendarRow(id: "lasting", name: "New", color: "#FF3B30")
        let rows = [work, holidays, added]
        XCTAssertEqual(CalendarRow.opened("work", in: rows, beforeAdding: ["work"]), work)
        XCTAssertEqual(CalendarRow.opened("temporary", in: rows, beforeAdding: ["work"]), added)
        XCTAssertNil(CalendarRow.opened("temporary", in: rows, beforeAdding: nil))
        XCTAssertNil(CalendarRow.opened("temporary", in: [work, holidays], beforeAdding: ["work"]))
        XCTAssertNil(CalendarRow.opened(nil, in: rows, beforeAdding: ["work"]))
    }

    func testDeletingACalendarSaysWhoIsToldAboutIt() {
        let words = { CalendarImpact(calendarId: "c", eventCount: $0, recipientCount: $1, cancellationCount: $2).words }
        XCTAssertEqual(words(0, 0, 0), "The calendar is empty; nothing else is deleted.")
        XCTAssertEqual(words(4, 0, 0), "Its events (4) are deleted too. Nobody is notified.")
        XCTAssertTrue(words(4, 2, 3).contains("(2) get cancellations (3)"))
    }

    // MARK: - Refusals
    func testARefusalIsToldOnceAndNotWhenAnotherOneIsDiscarded() {
        let change = { RefusedChange(id: $0, title: nil, kind: .changed, reason: .rejected) }
        XCTAssertEqual(MacSettingsView.newRefusal(in: [change("a"), change("b")], after: [change("a")])?.id, "b")
        XCTAssertNil(MacSettingsView.newRefusal(in: [change("a")], after: [change("a"), change("b")]))
        XCTAssertNil(MacSettingsView.newRefusal(in: [], after: [change("a")]))
    }

    // MARK: - Writes
    func testCalendarChangesWaitForTheOneBeforeAndForARefusalToBeSeen() {
        let model = ScriptedCalendarListScreenModel(state: CalendarListState(phase: .content, busy: true))
        let store = ScreenStore(model)
        let writes = CalendarWrites()
        writes.send(.change(.rename(calendarId: "temporary", name: "Work")), to: store)
        writes.send(.requestDelete(calendarId: "temporary"), to: store)
        XCTAssertEqual(model.actions, [])
        model.publish(CalendarListState(phase: .content, problem: true))
        writes.next(in: store)
        XCTAssertEqual(model.actions, [])
        writes.replaced("temporary", with: "lasting")
        model.publish(CalendarListState(phase: .content))
        writes.next(in: store)
        XCTAssertEqual(model.actions, [
            .change(.rename(calendarId: "lasting", name: "Work")), .requestDelete(calendarId: "lasting")
        ])
    }

    func testAWriteOutlivesThePageThatMadeIt() async {
        var model: ScriptedDevicesScreenModel? = ScriptedDevicesScreenModel(state: DevicesState())
        weak var held = model
        do {
            let store = ScreenStore(model ?? ScriptedDevicesScreenModel(state: DevicesState()))
            store.write(.confirm)
        }
        model = nil
        await Task.yield()
        XCTAssertEqual(held?.actions, [.confirm])
    }
}
