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
    private let sharedRow = TaskRow(
        id: "t2", title: "Koupit barvu", projectId: "shared", spaceId: "s1",
        assignees: [MemberView(userId: "u1", name: "Eva", former: false)]
    )

    private let projects = [
        TaskFilterOption(id: "shared", title: "Chata", count: 1, spaceId: "s1", isShared: true),
        TaskFilterOption(id: "sub", title: "Střecha", count: 0, spaceId: "s1"),
        TaskFilterOption(id: "other", title: "Byt", count: 0, spaceId: "s2", isShared: true),
        TaskFilterOption(id: "own", title: "Domov", count: 0)
    ]

    func testAssigneesAreSentOnlyWhenTheSetDiffers() {
        var draft = TaskDraft(row: sharedRow)
        XCTAssertNil(draft.assignees)
        XCTAssertEqual(draft.actions(changing: sharedRow), [])
        draft.assignees = ["u1"]
        XCTAssertEqual(draft.actions(changing: sharedRow), [], "Changed back")
        draft.assignees = []
        XCTAssertEqual(draft.actions(changing: sharedRow), [.setAssignees(taskId: "t2", userIds: [])])
        draft.assignees = ["u2", "u1"]
        XCTAssertEqual(draft.actions(changing: sharedRow), [.setAssignees(taskId: "t2", userIds: ["u2", "u1"])])
    }

    func testAssigneesGoAfterTheOtherWritesAndBeforeTheMove() {
        var draft = TaskDraft(row: sharedRow)
        draft.title = "Koupit štětec"
        draft.assignees = ["u2"]
        draft.projectId = "sub"
        XCTAssertEqual(draft.actions(changing: sharedRow), [
            .rename(taskId: "t2", title: "Koupit štětec"),
            .setAssignees(taskId: "t2", userIds: ["u2"]),
            .moveToProject(taskId: "t2", projectId: "sub")
        ])
    }

    func testPickedPeopleAreForgottenByAProjectOfAnotherTenantAndByNone() {
        let cases: [(name: String, project: String?, kept: [String]?)] = [
            ("same tenant", "sub", ["u2"]),
            ("another shared project", "other", nil),
            ("a personal project", "own", nil),
            ("no project", nil, nil)
        ]
        for item in cases {
            var draft = TaskDraft(row: sharedRow)
            draft.assignees = ["u2"]
            draft.setProject(item.project, in: projects)
            XCTAssertEqual(draft.assignees, item.kept, item.name)
            XCTAssertEqual(draft.projectId, item.project, item.name)
        }
    }

    func testOnlyAMoveToAnotherTenantLeavesTheTenantOfTheRow() {
        let cases: [(name: String, project: String?, leaves: Bool)] = [
            ("unchanged", "shared", false),
            ("same tenant", "sub", false),
            ("another shared project", "other", true),
            ("a personal project", "own", true),
            ("no project", nil, true),
            ("a project nobody offers", "gone", false)
        ]
        for item in cases {
            var draft = TaskDraft(row: sharedRow)
            draft.projectId = item.project
            XCTAssertEqual(draft.leavesTenant(of: sharedRow, in: projects), item.leaves, item.name)
        }
    }

    func testPeopleAreNotSentForATaskThatChangedItsTenantSinceTheCardOpened() {
        var draft = TaskDraft(row: sharedRow)
        draft.title = "Koupit štětec"
        draft.assignees = ["u2"]
        let moved = TaskRow(id: "t2", title: "Koupit barvu", projectId: "other", spaceId: "s2")
        let rename = TasksAction.rename(taskId: "t2", title: "Koupit štětec")

        XCTAssertEqual(draft.change(of: sharedRow, live: moved), .batch([rename], shown: ShownTask(sharedRow)))
        XCTAssertEqual(
            draft.change(of: sharedRow, live: sharedRow),
            .batch([rename, .setAssignees(taskId: "t2", userIds: ["u2"])], shown: ShownTask(sharedRow))
        )
    }

    func testANewTaskIsSentWithThePeopleAsPicked() {
        var draft = TaskDraft(date: nil, projectId: "shared")
        draft.title = "Barva"
        for picked in [nil, ["u1", "u2"], []] as [[String]?] {
            draft.assignees = picked
            XCTAssertEqual(
                draft.addAction(),
                .add(
                    title: "Barva", notes: "", date: nil, timeFrom: nil, projectId: "shared", flagged: false,
                    openDetails: false, assignees: picked
                )
            )
        }
        draft.assignees = ["u1"]
        draft.setProject("other", in: projects)
        XCTAssertNil(draft.assignees, "Another project sets the choice back to untouched")
    }

    @MainActor
    func testTheChipIsOfferedForASharedProjectThePersonMayChange() {
        var draft = TaskDraft(row: sharedRow)
        XCTAssertEqual(
            TaskAssigneesButton.chip(for: draft, row: sharedRow, projects: projects),
            TaskAssigneesButton.Chip(spaceId: "s1", title: "Eva", chosen: ["u1"])
        )
        let viewer = TaskRow(id: "t2", title: "x", projectId: "shared", spaceId: "s1", readOnly: true)
        XCTAssertNil(TaskAssigneesButton.chip(for: draft, row: viewer, projects: projects))
        draft.setProject("other", in: projects)
        XCTAssertNil(TaskAssigneesButton.chip(for: draft, row: sharedRow, projects: projects))
        XCTAssertNil(
            TaskAssigneesButton.chip(for: TaskDraft(date: nil, projectId: "own"), row: nil, projects: projects)
        )
        let new = TaskAssigneesButton.chip(for: TaskDraft(date: nil, projectId: "shared"), row: nil, projects: projects)
        XCTAssertEqual(new?.spaceId, "s1")
        XCTAssertNil(new?.chosen)
    }

    @MainActor
    func testThePickerFillsOnlyTheCardItWasOpenedFor() {
        var session = TasksScreen.EditSession(target: .existing(sharedRow), draft: TaskDraft(row: sharedRow))
        let pick = MemberPick(spaceId: "s1", chosen: [], sessionId: session.id)

        var moved = session
        moved.draft.setProject("other", in: projects)
        moved.take(["u2"], from: pick, projects: projects)
        XCTAssertNil(moved.draft.assignees, "Another tenant's members were not offered")

        session.take(["u2"], from: pick, projects: projects)
        XCTAssertEqual(session.draft.assignees, ["u2"])

        // A refused task takes the place of an empty new card while its picker is open.
        let empty = TasksScreen.EditSession(target: .new, draft: TaskDraft(date: nil, projectId: "shared"))
        var other = TasksScreen.EditSession(target: .new, draft: TaskDraft(date: nil, projectId: "shared"))
        other.take(["u2"], from: MemberPick(spaceId: "s1", chosen: [], sessionId: empty.id), projects: projects)
        XCTAssertNil(other.draft.assignees, "Another card")
    }
}
