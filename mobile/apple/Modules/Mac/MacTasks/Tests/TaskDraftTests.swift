import CoreKit
import XCTest

@testable import MacTasks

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

    func testTheChangeOfATaskNamesWhatTheCardShowed() {
        var draft = TaskDraft(row: row)
        XCTAssertNil(draft.change(of: row))
        draft.flagged = true
        XCTAssertEqual(
            draft.change(of: row),
            .batch([.flag(taskId: "t1", flagged: true)], shown: ShownTask(row))
        )
    }

    func testTheBlanksAroundNotesAreNotAChange() {
        var draft = TaskDraft(row: row)
        draft.notes = " Dvě věty.\n"
        XCTAssertEqual(draft.actions(changing: row), [])
    }

    // MARK: - Assignees
    private var sharedRow: TaskRow {
        TaskRow(
            id: "t2", title: "Natřít plot", projectId: "p2", spaceId: "s",
            assignees: [MemberView(userId: "1", name: "Anna", former: false)]
        )
    }

    func testPeopleLeftAsTheyWereSendNothing() {
        var draft = TaskDraft(row: sharedRow)
        XCTAssertEqual(draft.actions(changing: sharedRow), [])
        draft.assignees = ["1"]
        XCTAssertEqual(draft.actions(changing: sharedRow), [])
    }

    func testChangedPeopleAreSentBeforeTheMoveOfTheTask() {
        var draft = TaskDraft(row: sharedRow)
        draft.assignees = ["2"]
        draft.setProject("p3", from: "s", to: "s")
        XCTAssertEqual(
            draft.actions(changing: sharedRow),
            [.setAssignees(taskId: "t2", userIds: ["2"]), .moveToProject(taskId: "t2", projectId: "p3")]
        )
    }

    func testAProjectOfAnotherTenantDropsThePickedPeople() {
        for tenant in ["other", nil] {
            var draft = TaskDraft(row: sharedRow)
            draft.assignees = ["2"]
            draft.setProject("p4", from: "s", to: tenant)
            XCTAssertNil(draft.assignees, tenant ?? "personal")
        }
    }

    func testTheCardOfANewTaskNamesThePersonUntilPeopleArePicked() {
        var draft = TaskDraft(date: nil, projectId: "p2")
        XCTAssertEqual(draft.chosenAssignees(of: nil, me: "me"), ["me"])
        XCTAssertNotNil(draft.assigneesTitle(of: nil))
        draft.assignees = []
        XCTAssertNil(draft.assigneesTitle(of: nil))
        XCTAssertEqual(draft.chosenAssignees(of: nil, me: "me"), [])
    }
}
