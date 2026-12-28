import CoreKit
import XCTest

@testable import Alldots

/// The changes of a scene reach the window's undo manager, which takes them back and repeats them through the model.
final class UndoRegistrarTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testARegisteredChangeIsUndoneAndRedoneThroughTheModel() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let manager = UndoManager()
        manager.groupsByEvent = false

        manager.beginUndoGrouping()
        registrar.register(.deleteTask, back: true, in: manager)
        manager.endUndoGrouping()
        XCTAssertEqual(manager.undoActionName, UndoKind.deleteTask.actionName)

        manager.undo()
        XCTAssertEqual(model.undoCalls, 1)
        XCTAssertTrue(manager.canRedo)
        XCTAssertEqual(manager.redoActionName, UndoKind.deleteTask.actionName)

        manager.redo()
        XCTAssertEqual(model.redoCalls, 1)
        XCTAssertTrue(manager.canUndo)
    }

    @MainActor
    func testAChangeFollowsTheManagerThatReceivesTheShake() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let window = UndoManager()
        let field = UndoManager()
        for manager in [window, field] { manager.groupsByEvent = false }

        window.beginUndoGrouping()
        registrar.register(.editNote, back: true, in: window)
        window.endUndoGrouping()
        field.beginUndoGrouping()
        registrar.follow(field)
        field.endUndoGrouping()

        XCTAssertFalse(window.canUndo)
        XCTAssertTrue(field.canUndo)
        field.undo()
        XCTAssertEqual(model.undoCalls, 1)
        XCTAssertTrue(field.canRedo)
        XCTAssertFalse(window.canRedo)
    }

    @MainActor
    func testClearingDropsWhatTheManagerHoldsAndKeepsTheRegisteredChanges() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let manager = UndoManager()
        let typing = NSObject()
        var typingUndone = 0

        registrar.register(.editNote, back: true, in: manager)
        manager.registerUndo(withTarget: typing) { _ in typingUndone += 1 }
        registrar.follow(manager, clearing: true)

        manager.undo()
        XCTAssertEqual(model.undoCalls, 1, "The registered change must still be undone through the model")
        XCTAssertEqual(typingUndone, 0, "The typing the text view registered itself must be gone")
        XCTAssertFalse(manager.canUndo)
    }

    @MainActor
    func testClearingWhileMovingToAnotherManagerDropsItsTypingAndCarriesTheChanges() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let window = UndoManager()
        let field = UndoManager()
        let typing = NSObject()
        var typingUndone = 0

        window.groupsByEvent = false

        window.beginUndoGrouping()
        registrar.register(.editNote, back: true, in: window)
        window.endUndoGrouping()
        field.registerUndo(withTarget: typing) { _ in typingUndone += 1 }
        registrar.follow(field, clearing: true)

        XCTAssertFalse(window.canUndo, "The registered change must leave the manager it was in")
        field.undo()
        XCTAssertEqual(model.undoCalls, 1, "The registered change must be undone through the model")
        XCTAssertEqual(typingUndone, 0, "The typing the field registered itself must be gone")
        XCTAssertFalse(field.canUndo)
    }

    @MainActor
    func testAnUndoManagerWithRegisteredChangesIsReleasedWithItsWindow() {
        let registrar = UndoRegistrar(model: ScriptedUndoModel())
        weak var released: UndoManager?
        autoreleasepool {
            let manager = UndoManager()
            manager.groupsByEvent = false
            released = manager
            manager.beginUndoGrouping()
            registrar.register(.editNote, back: true, in: manager)
            manager.endUndoGrouping()
        }

        XCTAssertNil(released, "The undo handler must not keep the manager that holds it")
    }

    @MainActor
    func testEveryKindOfChangeHasATranslatedName() {
        for kind in UndoKind.allCases {
            XCTAssertFalse(kind.actionName.isEmpty)
            XCTAssertFalse(kind.actionName.hasPrefix("undo."), "\(kind) has no translation")
        }
    }
}
