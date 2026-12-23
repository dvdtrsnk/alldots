import CoreKit
import MacKit
import XCTest

@testable import MacTasks

/// A new task on its way to the server and back into the list.
@MainActor
final class TaskCreationTests: XCTestCase {

    // MARK: - Quick create
    func testCreatingWaitsUntilTheTaskIsStoredAndTellsARefusal() async throws {
        var draft = TaskDraft(date: nil, projectId: nil)
        draft.title = "Call"
        for refusal in [nil, FailureKind.unavailable] {
            let model = ScriptedTasksScreenModel(state: TasksState(saving: true, notice: .rejected))
            let store = TasksStore(model)
            let add = try XCTUnwrap(draft.addAction())
            async let answer = store.create(add)
            for _ in 0..<100 where model.actions.count < 2 { try await Task.sleep(for: .milliseconds(5)) }
            XCTAssertEqual(model.actions, [.dismissNotice, add])
            model.publish(TasksState(saving: false, notice: refusal))
            let told = await answer
            XCTAssertEqual(told, refusal)
        }
    }

    // MARK: - Refusals
    func testARefusedTaskWaitsForACardThatIsNotWrittenIn() {
        var unsaved = UnsavedTasks()
        XCTAssertNil(unsaved.next(over: nil))
        unsaved.keep(TaskDraft(refused: refused("First")))
        unsaved.keep(TaskDraft(refused: refused("Second")))

        var written = TaskEditSession(target: .new, draft: TaskDraft(date: "2026-12-23", projectId: nil))
        written.draft.notes = "Half a thought"
        XCTAssertNil(unsaved.next(over: written))
        let row = TaskRow(id: "t1", title: "")
        XCTAssertNil(unsaved.next(over: TaskEditSession(target: .existing(row), draft: TaskDraft(row: row))))

        written.draft.notes = " "
        let first = unsaved.next(over: written)
        XCTAssertEqual(first?.target, .new)
        XCTAssertEqual(first?.draft.title, "First")
        XCTAssertEqual(unsaved.next(over: nil)?.draft.title, "Second")
        XCTAssertNil(unsaved.next(over: nil))
    }

    func testARefusedTaskIsSentAgainAsItWas() {
        XCTAssertEqual(
            TaskDraft(refused: refused("Call")).addAction(),
            .add(
                title: "Call", notes: "Ask", date: "2026-12-23", timeFrom: "09:00", projectId: "p1", flagged: true,
                openDetails: false
            )
        )
    }

    private func refused(_ title: String) -> RefusedTask {
        RefusedTask(
            title: title, notes: "Ask", date: "2026-12-23", timeFrom: "09:00", projectId: "p1", flagged: true
        )
    }

    // MARK: - Arrivals
    func testTheRowOfACreatedTaskIsTheUnknownOneWithItsTitle() {
        var arrivals = TaskArrivals()
        arrivals.expect(title: "Call", in: list(["old"]))
        XCTAssertEqual(arrivals.arrived(in: list(["old"])), [])
        XCTAssertEqual(arrivals.arrived(in: list(["old", "new"])), ["new"])
        XCTAssertEqual(arrivals.arrived(in: list(["old", "new", "elsewhere"])), [])
    }

    private func list(_ ids: [String]) -> [TaskGroup] {
        [TaskGroup(kind: .today, rows: ids.map { TaskRow(id: $0, title: "Call") })]
    }
}
