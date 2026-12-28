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
            .setHabitsOnly(true),
            .setIncludeSubprojects(false), .setIncludeSubprojects(true), .clearFilters, .retry, .refresh,
            .search("umýt"), .toggleDone(taskId: "t1"), .skip(taskId: "t1"), .rename(taskId: "t1", title: "Nový"),
            .setNotes(taskId: "t1", notes: "Poznámka"), .flag(taskId: "t1", flagged: true),
            .reschedule(taskId: "t1", date: "2026-10-17", timeFrom: "09:00", timeTo: nil),
            .moveToProject(taskId: "t1", projectId: "p1"),
            .add(
                title: "Koupit", notes: "", date: nil, timeFrom: nil, projectId: nil, flagged: false,
                openDetails: false
            ),
            .openDetails(taskId: "t1"), .dismissNotice,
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
    func testTheOpenDetailsEffectOfASpaceTaskNamesTheSpace() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let router = RouterSpy()
        let viewModel = TasksViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.openDetails(taskId: "t8", spaceId: "s1"))
        model.emit(.openDetails(taskId: "t9"))
        try await eventually { router.shown.count == 2 }
        XCTAssertEqual(router.shown, ["t8", "t9"])
        XCTAssertEqual(router.spaces, ["s1", nil])
    }

    @MainActor
    func testTheDetailsAskedForWithAMoveOpenOnceWhenTheMoveIsOver() async throws {
        let offer = ItemMoveOffer(
            itemId: "t1", title: "t1", projectId: "p", projectTitle: "Chata", audience: .othersSee, contents: nil
        )
        let cases: [(name: String, moves: [ItemMoveView])] = [
            ("confirmed", [ItemMoveView(working: true), ItemMoveView(offer: offer), ItemMoveView(working: true)]),
            ("cancelled", [ItemMoveView(offer: offer)]),
            ("refused", [ItemMoveView(refusal: .readOnly)]),
            ("nothing asked", [ItemMoveView(working: true)])
        ]
        for item in cases {
            let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
            let viewModel = TasksViewModel(model: model, router: RouterSpy())
            let observer = Task { await viewModel.observe() }
            defer { observer.cancel() }
            viewModel.openDetails(taskId: "t1", afterMove: true)

            // A state from before the move started opens nothing.
            model.publish(TasksState(phase: .content, saving: true))
            try await eventually { viewModel.state.saving }
            for move in item.moves {
                model.publish(TasksState(phase: .content, move: move))
                try await eventually { viewModel.state.move == move }
            }
            XCTAssertEqual(model.actions, [], item.name)

            model.publish(TasksState(phase: .content))
            try await eventually { !model.actions.isEmpty }
            model.publish(TasksState(phase: .content, move: ItemMoveView(working: true)))
            try await eventually { viewModel.state.move.working }
            model.publish(TasksState(phase: .content))
            try await eventually { !viewModel.state.move.working }
            XCTAssertEqual(model.actions, [.openDetails(taskId: "t1")], item.name)
        }
    }

    @MainActor
    func testDetailsThatWaitForAMoveAreDroppedWhenTheMoveFails() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        for move in [ItemMoveView(working: true), ItemMoveView(failure: .unavailable), ItemMoveView()] {
            model.publish(TasksState(phase: .content, move: move))
            try await eventually { viewModel.state.move == move }
        }

        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    func testDetailsThatWaitForAMoveAreDroppedByALaterMoveOfAnotherTask() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        viewModel.send(.moveToProject(taskId: "t2", projectId: "p"))
        for move in [ItemMoveView(working: true), ItemMoveView()] {
            model.publish(TasksState(phase: .content, move: move))
            try await eventually { viewModel.state.move == move }
        }

        XCTAssertEqual(model.actions, [.moveToProject(taskId: "t2", projectId: "p")])
    }

    @MainActor
    func testANoticeShownBeforeTheTapDoesNotEndTheWaitForTheMove() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content, notice: .unavailable))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        model.publish(TasksState(phase: .content, saving: true, notice: .unavailable))
        try await eventually { viewModel.state.saving }
        model.publish(TasksState(phase: .content, notice: .unavailable, move: ItemMoveView(working: true)))
        try await eventually { viewModel.state.move.working }
        model.publish(TasksState(phase: .content, notice: .unavailable))
        try await eventually { !model.actions.isEmpty }

        XCTAssertEqual(model.actions, [.openDetails(taskId: "t1")])
    }

    @MainActor
    func testDetailsDoNotWaitBehindAnEarlierMoveThatIsStillOut() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content, move: ItemMoveView(working: true)))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        for move in [ItemMoveView(preparing: true), ItemMoveView()] {
            model.publish(TasksState(phase: .content, move: move))
            try await eventually { viewModel.state.move == move }
        }

        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    func testDetailsThatWaitForAMoveAreDroppedByAnotherCardAndByOtherDetails() async throws {
        let cases: [(name: String, other: (TasksViewModel) -> Void, sent: [TasksAction])] = [
            ("another card", { $0.dropAwaitedDetails() }, []),
            ("other details", { $0.send(.openDetails(taskId: "t2")) }, [.openDetails(taskId: "t2")])
        ]
        for item in cases {
            let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
            let viewModel = TasksViewModel(model: model, router: RouterSpy())
            let observer = Task { await viewModel.observe() }
            defer { observer.cancel() }
            viewModel.openDetails(taskId: "t1", afterMove: true)
            model.publish(TasksState(phase: .content, move: ItemMoveView(working: true)))
            try await eventually { viewModel.state.move.working }

            item.other(viewModel)
            model.publish(TasksState(phase: .content))
            try await eventually { !viewModel.state.move.working }

            XCTAssertEqual(model.actions, item.sent, item.name)
        }
    }

    @MainActor
    func testTheDetailsOpenWhileTheFilesOfTheMoveAreCopiedButNotForAnEarlierCopy() async throws {
        let copying = ItemMoveView(preparing: true)
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content, move: copying))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        // The copy of an earlier move is still shown while the changes of the card are written.
        model.publish(TasksState(phase: .content, saving: true, move: copying))
        try await eventually { viewModel.state.saving }
        XCTAssertEqual(model.actions, [])

        model.publish(TasksState(phase: .content, move: ItemMoveView(working: true)))
        try await eventually { viewModel.state.move.working }
        model.publish(TasksState(phase: .content, move: copying))
        try await eventually { !model.actions.isEmpty }
        XCTAssertEqual(model.actions, [.openDetails(taskId: "t1")])
    }

    @MainActor
    func testDetailsThatWaitForAMoveAreDroppedWhenTheChangeBeforeItIsRefused() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.openDetails(taskId: "t1", afterMove: true)

        model.publish(TasksState(phase: .content, notice: .rejected))
        try await eventually { viewModel.state.notice != nil }
        model.publish(TasksState(phase: .content, move: ItemMoveView(working: true)))
        try await eventually { viewModel.state.move.working }
        model.publish(TasksState(phase: .content))
        try await eventually { !viewModel.state.move.working }

        XCTAssertEqual(model.actions, [], "Another move opens nothing that was given up")
    }

    @MainActor
    func testTheDetailsWithoutAMoveAreAskedForAtOnce() {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        viewModel.openDetails(taskId: "t1", afterMove: false)
        XCTAssertEqual(model.actions, [.openDetails(taskId: "t1")])
    }

    @MainActor
    func testARefusedTaskIsShownInACardAgainOnceNoneIsWrittenIn() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        let sent = RefusedTask(
            title: "Koupit", notes: "Mléko", date: "2026-12-24", timeFrom: "09:00", projectId: "p1", flagged: true,
            assignees: ["u1", "u2"]
        )
        model.emit(.addRefused(sent))
        try await eventually { viewModel.unsaved != UnsavedTasks() }

        var written = TasksScreen.EditSession(target: .new, draft: TaskDraft(date: nil, projectId: nil))
        written.draft.notes = "Rozepsané"
        XCTAssertNil(viewModel.unsaved.next(over: written))
        written.draft.notes = " "
        let card = viewModel.unsaved.next(over: written)
        XCTAssertEqual(card?.draft, TaskDraft(refused: sent))
        XCTAssertEqual(
            card?.draft.addAction(),
            .add(
                title: "Koupit", notes: "Mléko", date: "2026-12-24", timeFrom: "09:00", projectId: "p1",
                flagged: true, openDetails: false, assignees: ["u1", "u2"]
            )
        )
        XCTAssertNil(viewModel.unsaved.next(over: nil))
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

    @MainActor
    func testEachAnswerOfTheMoveQuestionIsSentOnce() {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        viewModel.send(.confirmMove)
        viewModel.send(.dismissMove)
        XCTAssertEqual(model.actions, [.confirmMove, .dismissMove])
    }

    @MainActor
    func testThreeOffersInARowEachShow() async throws {
        let model = ScriptedTasksScreenModel(state: TasksState(phase: .content))
        let viewModel = TasksViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        for id in ["t1", "t2", "t3"] {
            let offer = ItemMoveOffer(
                itemId: id, title: id, projectId: "p", projectTitle: "Chata", audience: .othersSee, contents: nil
            )
            model.publish(TasksState(phase: .content, move: ItemMoveView(offer: offer)))
            try await eventually { viewModel.state.move.offer?.itemId == id }
            XCTAssertEqual(viewModel.state.move.offer, offer)
        }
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
    private(set) var spaces: [String?] = []

    // MARK: - TasksRouting
    func showDetails(taskId: String, spaceId: String?) {
        shown.append(taskId)
        spaces.append(spaceId)
    }
}
