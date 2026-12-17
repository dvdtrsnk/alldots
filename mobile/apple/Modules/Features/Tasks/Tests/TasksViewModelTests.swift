import CoreKit
import XCTest

@testable import TasksFeature

final class TasksViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .loading))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        defer { observer.cancel() }
        model.publish(TasksState(phase: .content, openCount: 3))
        try await eventually { viewModel.state.openCount == 3 }
        model.publish(TasksState(phase: .failure(.unavailable)))
        try await eventually { viewModel.state.phase == .failure(.unavailable) }
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let actions: [TasksAction] = [
            .selectTab(.all), .toggleHideDone, .setProject("p1"), .setProject(nil), .setFlaggedOnly(true),
            .setIncludeSubprojects(false), .setIncludeSubprojects(true), .clearFilters, .retry, .refresh,
            .search("umýt"), .toggleDone(taskId: "t1"), .skip(taskId: "t1"), .rename(taskId: "t1", title: "Nový"),
            .setNotes(taskId: "t1", notes: "Poznámka"), .flag(taskId: "t1", flagged: true),
            .reschedule(taskId: "t1", date: "2026-10-17", timeFrom: "09:00", timeTo: nil),
            .moveToProject(taskId: "t1", projectId: "p1"),
            .add(
                title: "Koupit", notes: "", date: nil, timeFrom: nil, projectId: nil, flagged: false,
                openDetails: false
            ),
            .openDetails(taskId: "t1"), .dismissNotice, .undo, .redo,
            .batch([.rename(taskId: "t1", title: "Nový"), .flag(taskId: "t1", flagged: true)])
        ]
        actions.forEach(viewModel.send)
        XCTAssertEqual(model.actions, actions)
    }

    @MainActor
    func testTheOpenDetailsEffectReachesTheRouter() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let router = RouterSpy()
        let viewModel = TasksViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.openDetails(taskId: "t7"))
        try await eventually { !router.shown.isEmpty }
        XCTAssertEqual(router.shown, ["t7"])
    }

    @MainActor
    func testEffectsRaisedBeforeObservationAreRoutedOnceItStarts() async throws {
        let router = RouterSpy()
        let model = ScriptedTasksScreenModel(
            state: TasksState(phase: .content),
            effects: [.openDetails(taskId: "t1"), .openDetails(taskId: "t2")]
        )
        let viewModel = TasksViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.shown.count == 2 }
        XCTAssertEqual(router.shown, ["t1", "t2"])
    }

    @MainActor
    func testARecordedChangeIsUndoneAndRedoneThroughTheUndoManager() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let undoManager = UndoManager()
        viewModel.undoManager = undoManager
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.emit(.undoRecorded(.deleteTask))
        try await eventually { undoManager.canUndo }
        XCTAssertEqual(undoManager.undoActionName, UndoKind.deleteTask.actionName)

        undoManager.undo()
        XCTAssertEqual(model.actions, [.undo])
        XCTAssertTrue(undoManager.canRedo)
        XCTAssertEqual(undoManager.redoActionName, UndoKind.deleteTask.actionName)

        undoManager.redo()
        XCTAssertEqual(model.actions, [.undo, .redo])
        XCTAssertTrue(undoManager.canUndo)
    }

    @MainActor
    func testTheBarUndoesThroughTheUndoManagerOrDirectlyWithoutOne() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        viewModel.undo()
        XCTAssertEqual(model.actions, [.undo])

        let undoManager = UndoManager()
        viewModel.undoManager = undoManager
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.undoRecorded(.editTask))
        try await eventually { undoManager.canUndo }
        viewModel.undo()
        XCTAssertEqual(model.actions, [.undo, .undo])
        XCTAssertTrue(undoManager.canRedo)
    }

    @MainActor
    func testEveryKindOfChangeHasAName() {
        for kind in UndoKind.allCases {
            XCTAssertFalse(kind.actionName.isEmpty)
            XCTAssertFalse(kind.actionName.hasPrefix("tasks.undo."), "\(kind) has no translation")
        }
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedTasksScreenModel?
        var viewModel: TasksViewModel?
        do {
            let model = ScriptedTasksScreenModel(state: TasksState())
            weakModel = model
            viewModel = TasksViewModel(model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    @MainActor
    func testALeftScreenKeepsItsModelUntilTheServerAnswered() async throws {
        weak var weakModel: ScriptedTasksScreenModel?
        var viewModel: TasksViewModel?
        do {
            let model = ScriptedTasksScreenModel(state: TasksState(saving: true))
            weakModel = model
            viewModel = TasksViewModel(model: model, router: RouterSpy())
        }
        viewModel?.finishSaving()
        viewModel = nil
        XCTAssertNotNil(weakModel)
        weakModel?.publish(TasksState(saving: false))
        try await eventually { weakModel == nil }
    }

    @MainActor
    func testALeftScreenWithNothingToSaveReleasesItsModelAtOnce() {
        weak var weakModel: ScriptedTasksScreenModel?
        var viewModel: TasksViewModel?
        do {
            let model = ScriptedTasksScreenModel(state: TasksState(saving: false))
            weakModel = model
            viewModel = TasksViewModel(model: model, router: RouterSpy())
        }
        viewModel?.finishSaving()
        viewModel = nil
        XCTAssertNil(weakModel)
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}

// MARK: - Spies
@MainActor
private final class RouterSpy: TasksRouting {

    // MARK: - Properties
    private(set) var shown: [String] = []

    // MARK: - TasksRouting
    func showDetails(taskId: String) {
        shown.append(taskId)
    }
}
