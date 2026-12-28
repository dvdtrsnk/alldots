import SharedSDK
import XCTest

@testable import CoreKit

private typealias Tasks = SharedTasksScreenModel

/// Checks every action and effect of the Tasks bridge against the Kotlin value it becomes.
final class SharedTasksActionMappingTests: XCTestCase {

    // MARK: - Actions
    @MainActor
    func testTasksMapsTheActionsOfTheFiltersTheSearchAndTheReload() throws {
        let select = try XCTUnwrap(Tasks.action(.selectTab(.all)) as? SharedSDK.TasksActionSelectTab)
        XCTAssertEqual(select.tab, .all)
        XCTAssertTrue(Tasks.action(.toggleHideDone) is SharedSDK.TasksActionToggleHideDone)
        let project = try XCTUnwrap(Tasks.action(.setProject("p1")) as? SharedSDK.TasksActionSetProject)
        XCTAssertEqual(project.projectId, "p1")
        let noProject = try XCTUnwrap(Tasks.action(.setProject(nil)) as? SharedSDK.TasksActionSetProject)
        XCTAssertNil(noProject.projectId)
        let flagged = try XCTUnwrap(
            Tasks.action(.setFlaggedOnly(true)) as? SharedSDK.TasksActionSetFlaggedOnly
        )
        XCTAssertTrue(flagged.flaggedOnly)
        let habits = try XCTUnwrap(Tasks.action(.setHabitsOnly(true)) as? SharedSDK.TasksActionSetHabitsOnly)
        XCTAssertTrue(habits.habitsOnly)
        let withSubprojects = try XCTUnwrap(
            Tasks.action(.setIncludeSubprojects(true)) as? SharedSDK.TasksActionSetIncludeSubprojects
        )
        XCTAssertTrue(withSubprojects.include)
        let ownOnly = try XCTUnwrap(
            Tasks.action(.setIncludeSubprojects(false)) as? SharedSDK.TasksActionSetIncludeSubprojects
        )
        XCTAssertFalse(ownOnly.include)
        XCTAssertTrue(Tasks.action(.clearFilters) is SharedSDK.TasksActionClearFilters)
        let search = try XCTUnwrap(Tasks.action(.search("umýt")) as? SharedSDK.TasksActionSearch)
        XCTAssertEqual(search.text, "umýt")
        XCTAssertTrue(Tasks.action(.retry) is SharedSDK.TasksActionRetry)
        XCTAssertTrue(Tasks.action(.refresh) is SharedSDK.TasksActionRefresh)
    }

    @MainActor
    func testTasksMapsTheActionsThatChangeATask() throws {
        let toggle = try XCTUnwrap(Tasks.action(.toggleDone(taskId: "t1")) as? SharedSDK.TasksActionToggleDone)
        XCTAssertEqual(toggle.taskId, "t1")
        let skip = try XCTUnwrap(Tasks.action(.skip(taskId: "t1")) as? SharedSDK.TasksActionSkipTask)
        XCTAssertEqual(skip.taskId, "t1")
        let rename = try XCTUnwrap(
            Tasks.action(.rename(taskId: "t1", title: "Nový")) as? SharedSDK.TasksActionRename
        )
        XCTAssertEqual([rename.taskId, rename.title], ["t1", "Nový"])
        let notes = try XCTUnwrap(
            Tasks.action(.setNotes(taskId: "t1", notes: "Poznámka")) as? SharedSDK.TasksActionSetNotes
        )
        XCTAssertEqual([notes.taskId, notes.notes], ["t1", "Poznámka"])
        let flag = try XCTUnwrap(
            Tasks.action(.flag(taskId: "t1", flagged: true)) as? SharedSDK.TasksActionFlagTask
        )
        XCTAssertEqual(flag.taskId, "t1")
        XCTAssertTrue(flag.flagged)
        let delete = try XCTUnwrap(Tasks.action(.delete(taskId: "t1")) as? SharedSDK.TasksActionDeleteTask)
        XCTAssertEqual(delete.taskId, "t1")
        let indent = try XCTUnwrap(Tasks.action(.indent(taskId: "t2")) as? SharedSDK.TasksActionIndentTask)
        XCTAssertEqual(indent.taskId, "t2")
        let outdent = try XCTUnwrap(Tasks.action(.outdent(taskId: "t3")) as? SharedSDK.TasksActionOutdentTask)
        XCTAssertEqual(outdent.taskId, "t3")
        let reschedule = try XCTUnwrap(
            Tasks.action(
                .reschedule(taskId: "t1", date: "2026-10-17", timeFrom: "14:00", timeTo: nil)
            ) as? SharedSDK.TasksActionReschedule
        )
        XCTAssertEqual([reschedule.taskId, reschedule.date, reschedule.timeFrom], ["t1", "2026-10-17", "14:00"])
        XCTAssertNil(reschedule.timeTo)
        let unscheduled = try XCTUnwrap(
            Tasks.action(
                .reschedule(taskId: "t1", date: nil, timeFrom: nil, timeTo: nil)
            ) as? SharedSDK.TasksActionReschedule
        )
        XCTAssertNil(unscheduled.date)
        let move = try XCTUnwrap(
            Tasks.action(.moveToProject(taskId: "t1", projectId: "p1")) as? SharedSDK.TasksActionMoveToProject
        )
        XCTAssertEqual([move.taskId, move.projectId], ["t1", "p1"])
        let leave = try XCTUnwrap(
            Tasks.action(.moveToProject(taskId: "t1", projectId: nil)) as? SharedSDK.TasksActionMoveToProject
        )
        XCTAssertNil(leave.projectId)
    }

    @MainActor
    func testTasksMapsTheActionsOfSharedProjects() throws {
        let mine = try XCTUnwrap(
            Tasks.action(.setAssignedToMeOnly(true)) as? SharedSDK.TasksActionSetAssignedToMeOnly
        )
        XCTAssertTrue(mine.only)
        let assign = try XCTUnwrap(
            Tasks.action(.setAssignees(taskId: "t1", userIds: ["u1", "u2"])) as? SharedSDK.TasksActionSetAssignees
        )
        XCTAssertEqual(assign.taskId, "t1")
        XCTAssertEqual(assign.userIds, ["u1", "u2"])
        XCTAssertTrue(Tasks.action(.confirmMove) is SharedSDK.TasksActionConfirmMove)
        XCTAssertTrue(Tasks.action(.dismissMove) is SharedSDK.TasksActionDismissMove)
        let chosen: [[String]?] = [nil, [], ["u1"]]
        for assignees in chosen {
            let add = try XCTUnwrap(
                Tasks.action(
                    .add(
                        title: "Nový", notes: "", date: nil, timeFrom: nil, projectId: "p1", flagged: false,
                        openDetails: false, assignees: assignees
                    )
                ) as? SharedSDK.TasksActionAdd
            )
            XCTAssertEqual(add.assignees, assignees)
        }
    }

    @MainActor
    func testTasksMapsWhatTheCardOfAGestureShowed() throws {
        let row = TaskRow(
            id: "t1", title: "Plan", notes: "Note", flagged: true, date: "2026-12-24",
            timeFrom: "09:00", timeTo: "10:00", projectId: "p1"
        )
        let actions = [TasksAction.rename(taskId: "t1", title: "Mine")]
        let batch = try XCTUnwrap(
            Tasks.action(.batch(actions, shown: ShownTask(row))) as? SharedSDK.TasksActionBatch
        )
        XCTAssertEqual(
            batch.shown,
            SharedSDK.ShownTask(
                title: "Plan", notes: "Note", date: "2026-12-24", timeFrom: "09:00", timeTo: "10:00",
                projectId: "p1", flagged: true
            )
        )
        let unchanged = try XCTUnwrap(Tasks.action(.batch(actions)) as? SharedSDK.TasksActionBatch)
        XCTAssertNil(unchanged.shown)
    }

    @MainActor
    func testTasksMapsTheActionsOfOneGesture() throws {
        let batch = try XCTUnwrap(
            Tasks.action(.batch([.rename(taskId: "t1", title: "Nový"), .flag(taskId: "t1", flagged: true)]))
                as? SharedSDK.TasksActionBatch
        )
        XCTAssertEqual(batch.actions.count, 2)
        XCTAssertTrue(batch.actions[0] is SharedSDK.TasksActionRename)
        XCTAssertTrue(batch.actions[1] is SharedSDK.TasksActionFlagTask)
    }

    @MainActor
    func testTasksMapsADraggedTaskToItsGroupAndNeighbours() throws {
        let kinds: [(CoreKit.TaskSectionKind, SharedSDK.TaskSectionKind)] = [
            (.late, .late), (.today, .today), (.tomorrow, .tomorrow), (.week, .week), (.later, .later),
            (.noDate, .none)
        ]
        for (kind, expected) in kinds {
            let move = try XCTUnwrap(
                Tasks.action(
                    .moveTask(taskId: "t1", section: kind, afterTaskId: "a", beforeTaskId: nil, ontoTaskId: "a")
                ) as? SharedSDK.TasksActionMoveTask
            )
            XCTAssertEqual(move.section, expected)
            XCTAssertEqual([move.taskId, move.afterTaskId, move.ontoTaskId], ["t1", "a", "a"])
            XCTAssertNil(move.beforeTaskId)
        }
        let between = try XCTUnwrap(
            Tasks.action(
                .moveTask(taskId: "t1", section: .today, afterTaskId: nil, beforeTaskId: "b", ontoTaskId: nil)
            ) as? SharedSDK.TasksActionMoveTask
        )
        XCTAssertNil(between.ontoTaskId)
    }

    @MainActor
    func testTasksMapsAddingATaskAndOpeningItsDetails() throws {
        let add = try XCTUnwrap(
            Tasks.action(
                .add(
                    title: "Nový",
                    notes: "Poznámka",
                    date: "2026-10-16",
                    timeFrom: "15:00",
                    projectId: "p1",
                    flagged: true,
                    openDetails: true
                )
            ) as? SharedSDK.TasksActionAdd
        )
        XCTAssertEqual([add.title, add.notes, add.date, add.timeFrom, add.projectId], [
            "Nový", "Poznámka", "2026-10-16", "15:00", "p1"
        ])
        XCTAssertTrue(add.flagged)
        XCTAssertTrue(add.openDetails)
        let bare = try XCTUnwrap(
            Tasks.action(
                .add(
                    title: "Nový", notes: "", date: nil, timeFrom: nil, projectId: nil,
                    flagged: false, openDetails: false
                )
            ) as? SharedSDK.TasksActionAdd
        )
        XCTAssertNil(bare.date)
        XCTAssertNil(bare.projectId)
        XCTAssertFalse(bare.flagged)
        XCTAssertFalse(bare.openDetails)
        let open = try XCTUnwrap(Tasks.action(.openDetails(taskId: "t1")) as? SharedSDK.TasksActionOpenDetails)
        XCTAssertEqual(open.taskId, "t1")
        XCTAssertTrue(Tasks.action(.dismissNotice) is SharedSDK.TasksActionDismissNotice)
    }

    // MARK: - Effects
    @MainActor
    func testTasksMapsEachEffect() {
        XCTAssertEqual(
            Tasks.effect(SharedSDK.TasksEffectOpenDetails(taskId: "t1", spaceId: nil)),
            .openDetails(taskId: "t1")
        )
        XCTAssertEqual(
            Tasks.effect(SharedSDK.TasksEffectOpenDetails(taskId: "t2", spaceId: "s1")),
            .openDetails(taskId: "t2", spaceId: "s1")
        )
        XCTAssertEqual(Tasks.effect(SharedSDK.TasksEffectAdded.shared), .added)
        let refused = SharedSDK.TasksActionAdd(
            title: "Call", notes: "Ask", date: "2026-12-23", timeFrom: "09:00", projectId: "p1", flagged: true,
            openDetails: false, assignees: ["u1"]
        )
        XCTAssertEqual(
            Tasks.effect(SharedSDK.TasksEffectAddRefused(task: refused)),
            .addRefused(RefusedTask(
                title: "Call", notes: "Ask", date: "2026-12-23", timeFrom: "09:00", projectId: "p1", flagged: true,
                assignees: ["u1"]
            ))
        )
    }

    @MainActor
    func testTheActionsOnSeveralTasksKeepTheirOrder() throws {
        let delete = try XCTUnwrap(
            Tasks.action(.deleteAll(taskIds: ["t2", "t1"])) as? SharedSDK.TasksActionDeleteTasks
        )
        XCTAssertEqual(delete.taskIds, ["t2", "t1"])
        let move = try XCTUnwrap(
            Tasks.action(.moveTasks(
                taskIds: ["t1", "t2"], section: .tomorrow, afterTaskId: "a", beforeTaskId: "b", ontoTaskId: "o"
            )) as? SharedSDK.TasksActionMoveTasks
        )
        XCTAssertEqual(move.taskIds, ["t1", "t2"])
        XCTAssertEqual(move.section, .tomorrow)
        XCTAssertEqual([move.afterTaskId, move.beforeTaskId, move.ontoTaskId], ["a", "b", "o"])
    }
}
