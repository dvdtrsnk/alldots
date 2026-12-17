import CoreKit
import SwiftUI
import XCTest

@testable import HabitsFeature

final class HabitsViewModelTests: XCTestCase {

    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedHabitsScreenModel(state: HabitsState())
        let viewModel = HabitsViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(HabitsPreview.state)
        try await eventually { viewModel.state.habits.count == 3 }
        XCTAssertEqual(viewModel.habit("series-run")?.name, "Long run")
        XCTAssertNil(viewModel.habit("nope"))
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedHabitsScreenModel(state: HabitsState())
        let viewModel = HabitsViewModel(model: model, router: RouterSpy())
        viewModel.send(.complete(seriesId: "s1"))
        viewModel.send(.stopTracking(seriesId: "s1"))
        viewModel.send(.openTask(seriesId: "s1"))
        viewModel.send(.dismissFailure)
        XCTAssertEqual(
            model.actions,
            [.complete(seriesId: "s1"), .stopTracking(seriesId: "s1"), .openTask(seriesId: "s1"), .dismissFailure]
        )
    }

    @MainActor
    func testTheScreenFinishesWhenTheHabitsAppModuleIsSwitchedOff() async throws {
        let model = ScriptedHabitsScreenModel(state: HabitsState())
        let viewModel = HabitsViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        XCTAssertFalse(viewModel.isFinished)
        model.emit(.close)
        try await eventually { viewModel.isFinished }
    }

    @MainActor
    func testTheTaskEffectOpensTheTaskOnceAlsoWhenRaisedBeforeObservation() async throws {
        let model = ScriptedHabitsScreenModel(state: HabitsState())
        let viewModel = HabitsViewModel(model: model, router: RouterSpy())
        model.emit(.showTask(itemId: "item-1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.openedTask == "item-1" }
        viewModel.openedTask = nil
        observer.cancel()
        let second = Task { await viewModel.observe() }
        defer { second.cancel() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNil(viewModel.openedTask, "The effect is delivered once")
    }

    @MainActor
    func testTheDetailsOfATaskComeFromTheRouter() {
        let router = RouterSpy()
        let viewModel = HabitsViewModel(model: ScriptedHabitsScreenModel(state: HabitsState()), router: router)
        _ = viewModel.taskDetails("item-2")
        XCTAssertEqual(router.tasks, ["item-2"])
    }
}

// MARK: - Support
@MainActor
private final class RouterSpy: HabitsRouting {

    var tasks: [String] = []

    func taskDetails(taskId: String) -> AnyView {
        tasks.append(taskId)
        return AnyView(EmptyView())
    }
}

/// Waits until `condition` holds, failing after two seconds.
@MainActor
private func eventually(_ condition: @MainActor () -> Bool) async throws {
    for _ in 0..<200 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("The condition did not hold in time")
}
