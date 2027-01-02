import CoreKit
import SwiftUI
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
    func testAfterItWasEmptiedNoManagerItRegisteredInTakesAChangeBackOrRepeatsIt() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let window = UndoManager()
        let field = UndoManager()
        registrar.beginSession(in: window)
        registrar.register(.addTask, back: true, in: window)
        registrar.register(.editTask, back: true, in: window)
        registrar.follow(field)
        field.undo()
        XCTAssertTrue(field.canUndo)
        XCTAssertTrue(field.canRedo)
        window.registerUndo(withTarget: self) { _ in XCTFail("The window's own entries must be gone too") }

        registrar.clear()

        for manager in [window, field] {
            XCTAssertFalse(manager.canUndo)
            XCTAssertFalse(manager.canRedo)
            manager.undo()
            manager.redo()
        }
        XCTAssertEqual(model.undoCalls, 1, "Only the undo before the clearing reached the model")
        XCTAssertEqual(model.redoCalls, 0)
        XCTAssertEqual(model.clearCalls, 1)

        registrar.follow(field)
        XCTAssertFalse(field.canUndo, "A change of before the clearing must not come back with a move")
    }

    @MainActor
    func testAChangeIsKeptForTheUndoManagerOfItsSessionAndLeftOutAfterTheSession() async throws {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let window = UndoManager()
        let observing = Task { await registrar.observe() }
        defer { observing.cancel() }
        model.record(.addTask)
        try await Task.sleep(for: .milliseconds(100))
        registrar.beginSession(in: window)
        XCTAssertEqual(window.undoActionName, UndoKind.addTask.actionName, "Stored before the manager was known")

        registrar.clear()
        model.record(.editTask)
        try await Task.sleep(for: .milliseconds(100))
        registrar.beginSession(in: window)
        XCTAssertFalse(window.canUndo, "Told after the session was cleared")

        model.record(.flagTask)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(window.undoActionName, UndoKind.flagTask.actionName)
        window.undo()
        XCTAssertFalse(window.canUndo)
    }

    @MainActor
    func testAChangeRegisteredInTheWindowBringsTheOlderOnesBackFromATextInput() {
        let model = ScriptedUndoModel()
        let registrar = UndoRegistrar(model: model)
        let window = UndoManager()
        let field = UndoManager()
        registrar.register(.addTask, back: true, in: window)
        registrar.register(.editTask, back: true, in: window)
        registrar.follow(field)

        registrar.register(.deleteTask, back: true, in: window)

        XCTAssertFalse(field.canUndo, "The older changes must leave the text input's manager")
        for (step, kind) in [UndoKind.deleteTask, .editTask, .addTask].enumerated() {
            XCTAssertEqual(window.undoActionName, kind.actionName)
            window.undo()
            XCTAssertEqual(model.undoCalls, step + 1, "Each change must be a step of its own")
        }
        XCTAssertFalse(window.canUndo)

        registrar.follow(field)
        registrar.register(.flagTask, back: true, in: window)
        registrar.clear()

        for manager in [window, field] { XCTAssertFalse(manager.canUndo) }
    }

    @MainActor
    func testTwoWindowsKeepTheirChangesApartAndAClosedOneLeavesNone() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let windows = (0..<2).map { _ in UIWindow(windowScene: scene) }
        let fields = windows.map { window in
            let field = UITextField()
            window.addSubview(field)
            return field
        }
        let managers = try fields.map { try XCTUnwrap($0.undoManager) }
        XCTAssertFalse(managers[0] === managers[1])
        let other = UndoRegistrar(model: ScriptedUndoModel())
        other.window = windows[1]
        other.register(.editTask, back: true, in: managers[1])
        weak var closed: UndoRegistrar?
        do {
            let registrar = UndoRegistrar(model: ScriptedUndoModel())
            closed = registrar
            registrar.window = windows[0]
            let own = UndoManager()
            registrar.register(.addTask, back: true, in: own)

            registrar.followShake(to: fields[1])
            XCTAssertTrue(own.canUndo, "The keyboard of the other window must not take the changes along")
            XCTAssertEqual(managers[1].undoActionName, UndoKind.editTask.actionName)

            registrar.followShake(to: fields[0])
            XCTAssertFalse(own.canUndo)
            XCTAssertTrue(managers[0].canUndo, "The keyboard of its own window must")
            other.followShake(to: fields[0], clearing: true)
            XCTAssertEqual(managers[0].undoActionName, UndoKind.addTask.actionName)
        }

        XCTAssertNil(closed)
        XCTAssertFalse(managers[0].canUndo, "No manager may hold an entry of a registrar that is gone")
        XCTAssertTrue(managers[1].canUndo, "The other window keeps its own")
    }

    /// The window of Semp lies over the scene's and has an undo manager of its own.
    @MainActor
    func testAChangeFollowsIntoTheWindowOfSempOverItsScene() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let registrar = UndoRegistrar(model: ScriptedUndoModel())
        let window = UIWindow(windowScene: scene)
        registrar.window = window
        let semp = SempLayerWindow(windowScene: scene, region: SempLayerHitRegion())
        let field = UITextField()
        semp.addSubview(field)
        let own = UndoManager()
        registrar.register(.addTask, back: true, in: own)

        registrar.followShake(to: field)

        XCTAssertFalse(own.canUndo)
        XCTAssertTrue(try XCTUnwrap(field.undoManager).canUndo)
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
