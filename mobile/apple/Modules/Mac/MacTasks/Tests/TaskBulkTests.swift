import CoreKit
import XCTest

@testable import MacTasks

/// What one gesture on several tasks sends.
final class TaskBulkTests: XCTestCase {

    // MARK: - Properties
    private let open = TaskRow(id: "a", title: "A", date: "2026-12-21", timeFrom: "09:00", timeTo: "10:00")
    private let done = TaskRow(id: "b", title: "B", done: true, flagged: true, date: "2026-12-21")
    private let undated = TaskRow(id: "c", title: "C")

    // MARK: - Marks
    func testTheOpenTasksAreFinishedAndOnlyClosedOnesOpened() {
        XCTAssertEqual(TaskBulk.toggleDone([open, done, undated]), [.toggleDone(taskId: "a"), .toggleDone(taskId: "c")])
        XCTAssertEqual(TaskBulk.toggleDone([done]), [.toggleDone(taskId: "b")])
    }

    func testTheFlagIsSetUntilAllHaveIt() {
        XCTAssertEqual(TaskBulk.toggleFlag([open, done]), [.flag(taskId: "a", flagged: true)])
        XCTAssertEqual(TaskBulk.toggleFlag([done]), [.flag(taskId: "b", flagged: false)])
    }

    func testWontDoLeavesFinishedTasksAloneWhileOneIsOpen() {
        XCTAssertEqual(TaskBulk.skip([open, done]), [.skip(taskId: "a")])
        XCTAssertEqual(TaskBulk.skip([done]), [.skip(taskId: "b")])
        XCTAssertEqual(TaskBulk.skip([TaskRow(id: "s", title: "S", skipped: true)]), [])
    }

    // MARK: - Schedule
    func testTheCommonScheduleLeavesOutWhatDiffers() {
        XCTAssertEqual(TaskBulk.commonSchedule(of: [open, done]), TaskSchedule(date: "2026-12-21"))
        XCTAssertEqual(TaskBulk.commonSchedule(of: [open, undated]), TaskSchedule())
    }

    func testANewDayKeepsTheTimesOfEachTask() {
        let old = TaskBulk.commonSchedule(of: [open, done])
        XCTAssertEqual(TaskBulk.reschedule([open, done], from: old, to: old.on("2026-12-24")), [
            .reschedule(taskId: "a", date: "2026-12-24", timeFrom: "09:00", timeTo: "10:00"),
            .reschedule(taskId: "b", date: "2026-12-24", timeFrom: nil, timeTo: nil)
        ])
    }

    func testANewTimeKeepsTheDay() {
        let old = TaskBulk.commonSchedule(of: [open])
        XCTAssertEqual(TaskBulk.reschedule([open], from: old, to: old.from("14:00")), [
            .reschedule(taskId: "a", date: "2026-12-21", timeFrom: "14:00", timeTo: "10:00")
        ])
    }

    func testAChangedStartLeavesDifferentEndsAlone() {
        let longer = TaskRow(id: "d", title: "D", date: "2026-12-21", timeFrom: "09:00", timeTo: "11:00")
        let old = TaskBulk.commonSchedule(of: [open, longer])
        XCTAssertEqual(TaskBulk.reschedule([open, longer], from: old, to: old.from("08:30")), [
            .reschedule(taskId: "a", date: "2026-12-21", timeFrom: "08:30", timeTo: "10:00"),
            .reschedule(taskId: "d", date: "2026-12-21", timeFrom: "08:30", timeTo: "11:00")
        ])
        XCTAssertEqual(TaskBulk.reschedule([open, longer], from: old, to: old.from(nil)), [
            .reschedule(taskId: "a", date: "2026-12-21", timeFrom: nil, timeTo: nil),
            .reschedule(taskId: "d", date: "2026-12-21", timeFrom: nil, timeTo: nil)
        ])
    }

    func testANewDayForTasksOfDifferentTimesKeepsStartsAndEnds() {
        let later = TaskRow(id: "d", title: "D", date: "2026-12-22", timeFrom: "14:00", timeTo: "15:00")
        let old = TaskBulk.commonSchedule(of: [open, later])
        XCTAssertEqual(TaskBulk.reschedule([open, later], from: old, to: old.on("2026-12-24")), [
            .reschedule(taskId: "a", date: "2026-12-24", timeFrom: "09:00", timeTo: "10:00"),
            .reschedule(taskId: "d", date: "2026-12-24", timeFrom: "14:00", timeTo: "15:00")
        ])
    }

    func testNoDayTakesTheDayFromTasksOfDifferentDays() {
        let old = TaskBulk.commonSchedule(of: [open, undated])
        XCTAssertEqual(TaskBulk.reschedule([open, undated], from: old, to: old.on(nil)), [
            .reschedule(taskId: "a", date: nil, timeFrom: nil, timeTo: nil),
            .reschedule(taskId: "c", date: nil, timeFrom: nil, timeTo: nil)
        ])
    }

    // MARK: - Tree
    func testTheTasksShownBelowADraggedOneMoveAlong() {
        let group = TaskGroup(kind: .today, rows: [
            TaskRow(id: "p", title: "P"), TaskRow(id: "p1", title: "P1", depth: 1),
            TaskRow(id: "p11", title: "P11", depth: 2), TaskRow(id: "q", title: "Q"),
            TaskRow(id: "q1", title: "Q1", depth: 1)
        ])
        XCTAssertEqual(TaskBulk.withSubtasks(["p"], in: [group]), ["p", "p1", "p11"])
        XCTAssertEqual(TaskBulk.withSubtasks(["p1", "q"], in: [group]), ["p1", "p11", "q", "q1"])
    }

    func testOnlyTheTopmostOfTheSelectedTasksChangeTheirLevel() {
        let group = TaskGroup(kind: .today, rows: [
            TaskRow(id: "o", title: "O"), TaskRow(id: "p", title: "P"), TaskRow(id: "p1", title: "P1", depth: 1),
            TaskRow(id: "p2", title: "P2", depth: 1)
        ])
        XCTAssertEqual(TaskBulk.topmost(["p", "p1", "p2"], in: [group]), ["p"])
        XCTAssertEqual(TaskBulk.topmost(["p1", "p2"], in: [group]), ["p1", "p2"])
    }

    // MARK: - Delete
    func testOnlyADeleteThatTakesMoreThanTheRowsAsks() {
        XCTAssertFalse(TaskDeletion.asks(for: [open, done]))
        XCTAssertTrue(TaskDeletion.asks(for: [open, TaskRow(id: "s", title: "S", repeats: .daily)]))
        let parent = TaskRow(id: "p", title: "P", hasSubtasks: true)
        XCTAssertTrue(TaskDeletion.asks(for: [parent]))
        XCTAssertEqual(TaskDeletion.title(of: [parent]), "Delete “P”?")
        XCTAssertEqual(TaskDeletion.message(of: [parent]), "Its subtasks will be deleted too.")
        XCTAssertEqual(TaskDeletion.title(of: [parent, open]), "Delete 2 tasks?")
        XCTAssertEqual(TaskDeletion.done(DeletedTask(id: "p", title: "P", count: 2)), "Deleted 2 tasks")
    }

    // MARK: - Arrivals
    func testACreatedTaskIsFoundByItsTitleAmongTheNewRowsOnce() {
        var arrivals = TaskArrivals()
        let before = [TaskGroup(kind: .today, rows: [TaskRow(id: "1", title: "Milk")])]
        XCTAssertEqual(arrivals.arrived(in: before), [])
        arrivals.expect(title: "Milk", in: before)
        XCTAssertEqual(arrivals.arrived(in: before), [])
        let after = [TaskGroup(kind: .today, rows: [TaskRow(id: "1", title: "Milk"), TaskRow(id: "2", title: "Milk")])]
        XCTAssertEqual(arrivals.arrived(in: after), ["2"])
        XCTAssertEqual(arrivals.arrived(in: after), [])
    }
}
