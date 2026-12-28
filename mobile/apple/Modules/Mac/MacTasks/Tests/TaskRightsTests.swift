import CoreKit
import XCTest

@testable import MacTasks

/// What a person who only reads a shared project is offered, and what a person who may write it is.
final class TaskRightsTests: XCTestCase {

    // MARK: - Properties
    private let own = TaskRow(id: "a", title: "A")
    private let shared = TaskRow(id: "b", title: "B", spaceId: "s", treeKey: "s")
    private let read = TaskRow(id: "c", title: "C", spaceId: "s", readOnly: true, treeKey: nil)

    // MARK: - Rights
    func testOnlyAWritableTaskOfASharedProjectHasPeopleToAssign() {
        for (row, mayChange, canAssign) in [(own, true, false), (shared, true, true), (read, false, false)] {
            XCTAssertEqual(row.mayChange, mayChange, row.id)
            XCTAssertEqual(row.canAssign, canAssign, row.id)
        }
    }

    // MARK: - Commands
    func testACommandThatWritesTakesOnlyTheWritableTasksOfAMixedSelection() {
        let rows = [own, shared, read]
        let writing: [TaskCommand] = [.edit, .toggleDone, .skip, .toggleFlag, .pickDate, .pickProject, .delete]
        for command in writing {
            XCTAssertEqual(command.targets(in: rows).map(\.id), ["a", "b"], "\(command)")
            XCTAssertEqual(command.targets(in: [read]), [], "\(command)")
        }
        for command in [TaskCommand.open, .openInTab, .askSemp] {
            XCTAssertEqual(command.targets(in: rows).map(\.id), ["a", "b", "c"], "\(command)")
        }
    }

    // MARK: - Dragging
    func testATreeIsOfOneTenantAndATaskOnlyReadKeepsItsPlace() {
        XCTAssertTrue(TaskDropRule.canBeBelow([shared], shared))
        XCTAssertTrue(TaskDropRule.canBeBelow([own], own))
        XCTAssertFalse(TaskDropRule.canBeBelow([own], shared))
        XCTAssertFalse(TaskDropRule.canBeBelow([shared], own))
        XCTAssertFalse(TaskDropRule.canBeBelow([read], shared))
        XCTAssertFalse(TaskDropRule.canBeBelow([shared], read))
    }
}
