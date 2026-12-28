import CoreKit
import SwiftUI
import XCTest

@testable import Alldots

/// The debug menu the sign-in form's hidden gesture asks the Auth router for: it opens as a sheet over the shown
/// `AppScene` with a model of its own, and never above the wake guard.
final class ServerEnvironmentMenuTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheAuthRouterOpensTheDebugMenuSheet() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }

        AppAuthRouter(context: scene.navigation).showDebugMenu()

        try await eventually { window.presentsSheet && models.serverEnvironmentModels == 1 }
        XCTAssertTrue(scene.navigation.serverEnvironment.isPresented)
        XCTAssertTrue(window.presentsSheet, "The window must show the debug menu")
        XCTAssertEqual(models.serverEnvironmentModels, 1, "The sheet must make its own model once")
        window.close()
    }

    @MainActor
    func testWhileAMissionRingsTheDebugMenuOpensNothingAndARingingMissionClosesIt() async throws {
        let models = SignedInModels()
        let guardModel = ScriptedWakeGuardScreenModel(state: WakeGuardState())
        models.scriptedWakeGuard = guardModel
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        let router = AppAuthRouter(context: scene.navigation)
        router.showDebugMenu()
        try await eventually { window.presentsSheet }

        guardModel.publish(WakeGuardState(phase: .scanning, codeCount: 1))
        try await eventually { scene.navigation.isBlocked && !window.presentsSheet }
        XCTAssertFalse(scene.navigation.serverEnvironment.isPresented, "No sheet may stay above the wake guard")

        router.showDebugMenu()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(scene.navigation.serverEnvironment.isPresented)
        XCTAssertFalse(window.presentsSheet, "The debug menu must not open above the wake guard")
        window.close()
    }
}
