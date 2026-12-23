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
