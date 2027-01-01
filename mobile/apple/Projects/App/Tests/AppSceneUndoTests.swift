import CoreKit
import XCTest

@testable import Alldots

/// The window of an `AppScene` and its undo manager outlive a session, and what the session changed does not.
final class AppSceneUndoTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheNextSessionInTheSameWindowTakesBackOnlyItsOwnChanges() async throws {
        // The window learns of a sign-out and of a session the server ended by the same state, and may see only the
        // next sign-in.
        let ends: [(name: String, state: SessionState?)] = [("signed out or ended", .signedOut), ("replaced", nil)]
        for end in ends {
            let models = SignedInModels()
            let undo = ScriptedUndoModel()
            models.scriptedUndo = undo
            let session = ScriptedSessionScreenModel(state: Self.signedIn(1))
            models.scriptedSession = session
            let window = try SceneWindow(closedAfter: self)
            defer { window.close() }
            let scene = AppComposition(models: models)
            try await window.show(AppScene(composition: scene))
            let manager = try XCTUnwrap(window.undoManager)
            XCTAssertTrue(scene.undo.window?.undoManager === manager, "The registrar must know its window")
            undo.record(.addTask)
            try await eventually { manager.canUndo }
            XCTAssertTrue(manager.canUndo, "The change must be registered with the window: \(end.name)")

            if let state = end.state {
                session.publish(state)
                try await eventually { undo.clearCalls == 1 }
                XCTAssertFalse(manager.canUndo, "The sign-in screen must offer nothing: \(end.name)")
            }
            session.publish(Self.signedIn(2))
            try await eventually { undo.clearCalls == 1 && scene.navigation.stack(for: .overview) != nil }
            XCTAssertEqual(undo.clearCalls, 1, end.name)
            XCTAssertFalse(manager.canUndo, "The next session must be offered nothing: \(end.name)")
            XCTAssertFalse(manager.canRedo, end.name)

            undo.record(.deleteTask)
            try await eventually { manager.canUndo }
            XCTAssertEqual(manager.undoActionName, UndoKind.deleteTask.actionName, end.name)
            manager.undo()
            XCTAssertEqual(undo.undoCalls, 1, end.name)
            XCTAssertFalse(manager.canUndo, end.name)
        }
    }

    @MainActor
    func testAChangeStoredAfterTheContentWentIsNotOfferedToTheNextSession() async throws {
        let models = SignedInModels()
        let undo = ScriptedUndoModel()
        models.scriptedUndo = undo
        let session = ScriptedSessionScreenModel(state: Self.signedIn(1))
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let manager = try XCTUnwrap(window.undoManager)
        session.publish(.unreachable)
        try await eventually { models.liveUpdateCalls == [true, false] }
        XCTAssertEqual(models.liveUpdateCalls, [true, false], "The signed-in content must be gone")

        undo.record(.addTask)
        try await eventually { manager.canUndo }
        XCTAssertTrue(manager.canUndo, "The change must not wait for the next content")
        session.publish(.signedOut)
        try await eventually { undo.clearCalls == 1 }
        session.publish(Self.signedIn(2))
        try await eventually { models.liveUpdateCalls.last == true }

        XCTAssertFalse(manager.canUndo)
        undo.record(.deleteTask)
        try await eventually { manager.canUndo }
        XCTAssertEqual(manager.undoActionName, UndoKind.deleteTask.actionName)
        manager.undo()
        XCTAssertFalse(manager.canUndo, "Only the change of the next session may be registered")
    }

    // MARK: - Helpers
    private static func signedIn(_ signIn: Int) -> SessionState {
        .signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example", signIn: signIn))
    }
}
