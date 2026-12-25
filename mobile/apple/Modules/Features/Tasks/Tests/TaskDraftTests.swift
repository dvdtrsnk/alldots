import CoreKit
import XCTest

@testable import TasksFeature

/// What leaving a task's card sends: the whole draft for a new task, only what differs for an existing one.
final class TaskDraftTests: XCTestCase {

    // MARK: - Properties
    private let row = TaskRow(
        id: "t1", title: "Umýt koupelnu", notes: "Dvě věty.", flagged: false, date: "2026-10-16",
        timeFrom: "14:00", timeTo: "15:30", projectId: "p1", projectTitle: "Domov"
    )

    // MARK: - New task
    func testANewDraftHoldsTheDayAndTheProjectTheListPresets() {
        let draft = TaskDraft(date: "2026-10-16", projectId: "p1")
        XCTAssertEqual(draft.date, "2026-10-16")
        XCTAssertEqual(draft.projectId, "p1")
        XCTAssertEqual(draft.title, "")
        XCTAssertFalse(draft.flagged)
        XCTAssertNil(draft.timeFrom)
    }

    func testABlankTitleCreatesNothing() {
        var draft = TaskDraft(date: "2026-10-16", projectId: nil)
        XCTAssertTrue(draft.isBlank)
        XCTAssertNil(draft.addAction())
        draft.title = " \n  "
        draft.notes = "Poznámka"
        draft.flagged = true
        XCTAssertTrue(draft.isBlank)
        XCTAssertNil(draft.addAction(openDetails: true))
    }

    func testATitledDraftIsCreatedWithEverythingItHolds() {
        var draft = TaskDraft(date: nil, projectId: "p1")
        draft.title = "  Koupit mléko "
        draft.notes = " Plnotučné\n"
        draft.setDate("2026-10-17")
        draft.setTime("18:00")
        draft.flagged = true
        XCTAssertEqual(
            draft.addAction(),
            .add(
                title: "Koupit mléko", notes: "Plnotučné", date: "2026-10-17", timeFrom: "18:00",
                projectId: "p1", flagged: true, openDetails: false
            )
        )
        XCTAssertEqual(
            draft.addAction(openDetails: true),
            .add(
                title: "Koupit mléko", notes: "Plnotučné", date: "2026-10-17", timeFrom: "18:00",
                projectId: "p1", flagged: true, openDetails: true
            )
        )
    }

    func testRemovingTheDayRemovesTheTimeToo() {
        var draft = TaskDraft(row: row)
        draft.setDate(nil)
        XCTAssertNil(draft.date)
        XCTAssertNil(draft.timeFrom)
        XCTAssertNil(draft.timeTo)
    }

    func testRemovingTheStartRemovesTheEndToo() {
        var draft = TaskDraft(row: row)
        draft.setTime(nil)
        XCTAssertNil(draft.timeFrom)
        XCTAssertNil(draft.timeTo)
    }

    func testAnotherStartKeepsTheEndForTheSharedLayerToJudge() {
        var draft = TaskDraft(row: row)
        draft.setTime("16:00")
        XCTAssertEqual(draft.timeFrom, "16:00")
        XCTAssertEqual(draft.timeTo, "15:30")
    }

    // MARK: - Existing task
    func testAnUntouchedDraftOfATaskSendsNothing() {
        XCTAssertEqual(TaskDraft(row: row).actions(changing: row), [])
    }

    func testEachChangedValueIsItsOwnAction() {
        var draft = TaskDraft(row: row)
        draft.title = "  Umýt vanu "
        draft.notes = ""
        draft.flagged = true
        draft.projectId = nil
        XCTAssertEqual(
            draft.actions(changing: row),
            [
                .rename(taskId: "t1", title: "Umýt vanu"),
                .setNotes(taskId: "t1", notes: ""),
                .flag(taskId: "t1", flagged: true),
                .moveToProject(taskId: "t1", projectId: nil)
            ]
        )
    }

    func testACardNamesWhatItShowedOnceTheListShowsTheTaskOtherwise() {
        let renamed = TaskRow(
            id: "t1", title: "Evin úklid", notes: "Dvě věty.", flagged: false, date: "2026-10-16",
            timeFrom: "14:00", timeTo: "15:30", projectId: "p1", projectTitle: "Domov"
        )
        let listed = { TasksState(groups: [TaskGroup(kind: .today, rows: [$0])]) }
        let shared = TasksState(spaceGroups: [SpaceTaskGroup(spaceId: "s", spaceName: "Rodina", rows: [renamed])])
        XCTAssertNil(ShownTask(row, changedIn: listed(row)))
        XCTAssertNil(ShownTask(row, changedIn: TasksState()))
        XCTAssertEqual(ShownTask(row, changedIn: listed(renamed)), ShownTask(row))
        XCTAssertEqual(ShownTask(row, changedIn: shared), ShownTask(row))
    }

    func testAnEmptiedTitleKeepsTheTitleTheTaskHas() {
        var draft = TaskDraft(row: row)
        draft.title = "   "
        draft.flagged = true
        XCTAssertEqual(draft.actions(changing: row), [.flag(taskId: "t1", flagged: true)])
    }

    func testAChangedDayOrTimeIsOneRescheduleWithBothTimes() {
        var draft = TaskDraft(row: row)
        draft.setDate("2026-10-17")
        XCTAssertEqual(
            draft.actions(changing: row),
            [.reschedule(taskId: "t1", date: "2026-10-17", timeFrom: "14:00", timeTo: "15:30")]
        )
        draft = TaskDraft(row: row)
        draft.setTime("16:00")
        XCTAssertEqual(
            draft.actions(changing: row),
            [.reschedule(taskId: "t1", date: "2026-10-16", timeFrom: "16:00", timeTo: "15:30")]
        )
        draft = TaskDraft(row: row)
        draft.setDate(nil)
        XCTAssertEqual(
            draft.actions(changing: row),
            [.reschedule(taskId: "t1", date: nil, timeFrom: nil, timeTo: nil)]
        )
    }

    func testTheBlanksAroundNotesAreNotAChange() {
        var draft = TaskDraft(row: row)
        draft.notes = " Dvě věty.\n"
        XCTAssertEqual(draft.actions(changing: row), [])
    }
}
