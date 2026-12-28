@testable import AlldotsMac
import CoreKit
import XCTest

@MainActor
final class MacUndoTests: XCTestCase {

    func testAStoredChangeIsTakenBackThroughTheModelAndARefusalIsTold() async throws {
        let model = ScriptedUndoModel()
        let undo = MacUndo(model: model)
        var refusals = 0
        undo.refused = { refusals += 1 }
        undo.start()
        model.record(.deleteTask)
        try await eventually { undo.manager.canUndo }
        XCTAssertEqual(undo.manager.undoActionName, UndoKind.deleteTask.actionName)
        undo.manager.undo()
        XCTAssertEqual(model.undoCalls, 1)
        XCTAssertTrue(undo.manager.canRedo)
        model.fail(.unavailable)
        try await eventually { refusals == 1 }
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
