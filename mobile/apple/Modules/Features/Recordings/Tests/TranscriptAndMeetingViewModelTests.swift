import CoreKit
import SwiftUI
import XCTest

@testable import RecordingsFeature

final class TranscriptAndMeetingViewModelTests: XCTestCase {

    // MARK: - Transcript
    @MainActor
    func testTheTranscriptRepublishesStateAndForwardsEveryIntent() async throws {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState())
        let viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(TranscriptState(phase: .content, title: "Client meeting"))
        try await eventually { viewModel.state.title == "Client meeting" }
        viewModel.send(.selectTab(.transcript))
        viewModel.send(.search("x"))
        viewModel.send(.togglePlay)
        viewModel.send(.assignSpeaker(personId: "p1"))
        XCTAssertEqual(
            model.actions,
            [.selectTab(.transcript), .search("x"), .togglePlay, .assignSpeaker(personId: "p1")]
        )
    }

    @MainActor
    func testTheEventEffectOfATranscriptReachesTheRouterOnce() async throws {
        let router = RouterSpy()
        let model = ScriptedTranscriptScreenModel(state: TranscriptState())
        let viewModel = TranscriptViewModel(model: model, router: router)
        model.emit(.openEvent(eventId: "e1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls == ["event:e1"] }
    }

    @MainActor
    func testTheTranscriptRefreshAsksTheModelToRefresh() async {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content))
        let viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        await viewModel.refresh()
        XCTAssertEqual(model.actions, [.refresh])
    }

    @MainActor
    func testTranscriptRefreshLastsWhileTheModelIsRefreshing() async throws {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, refreshing: true))
        let viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        let flag = RefreshFlag()
        let refresh = Task { @MainActor in
            await viewModel.refresh()
            flag.finished = true
        }
        defer { refresh.cancel() }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.refresh])
        XCTAssertFalse(flag.finished, "A pull to refresh lasts while the transcript refreshes")
        model.publish(TranscriptState(phase: .content, refreshing: false))
        try await eventually { flag.finished }
    }

    @MainActor
    func testReleasingTheTranscriptViewModelReleasesItsModel() {
        weak var weakModel: ScriptedTranscriptScreenModel?
        var viewModel: TranscriptViewModel?
        do {
            let model = ScriptedTranscriptScreenModel(state: TranscriptState())
            weakModel = model
            viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - The project of a transcript
    @MainActor
    func testEveryStepOfTheChoiceOfAProjectSendsItsActionOnce() {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState())
        let viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        let steps: [TranscriptProjectAction] = [
            .openPicker, .pick(projectId: "p1"), .pick(projectId: nil), .confirmMove, .dismissMove, .retry,
            .closePicker
        ]
        steps.forEach { viewModel.send(.project($0)) }
        XCTAssertEqual(model.actions, steps.map { .project($0) })
    }

    @MainActor
    func testTheProjectRowIsAButtonOnlyForAPersonWhoMayChangeTheProject() {
        XCTAssertEqual(TranscriptState(canSetProject: true).projectRowAction, .project(.openPicker))
        XCTAssertNil(TranscriptState(canSetProject: false).projectRowAction)
        XCTAssertNotEqual(renderingOfProjectRow(canSetProject: true), renderingOfProjectRow(canSetProject: false))
    }

    @MainActor
    func testAStateAfterAMoveClosesAndRoutesNothing() async throws {
        let router = RouterSpy()
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content))
        let viewModel = TranscriptViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(TranscriptState(phase: .content, title: "Moved", move: ItemMoveView(preparing: true)))
        try await eventually { viewModel.state.title == "Moved" }
        XCTAssertFalse(viewModel.isClosing)
        XCTAssertEqual(router.calls, [])
        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    private func renderingOfProjectRow(canSetProject: Bool) -> Data? {
        let state = TranscriptState(
            phase: .content,
            project: TranscriptContextItem(id: "p1", name: "Home", inherited: false, isShared: true),
            canSetProject: canSetProject
        )
        let model = ScriptedTranscriptScreenModel(state: state)
        let screen = TranscriptScreen(viewModel: TranscriptViewModel(model: model, router: RouterSpy()))
        let renderer = ImageRenderer(content: screen.projectRow.frame(width: 320))
        renderer.scale = 1
        return renderer.uiImage?.pngData()
    }

    // MARK: - Meeting
    @MainActor
    func testTheMeetingRepublishesStateAndForwardsEveryIntent() async throws {
        let model = ScriptedMeetingScreenModel(state: MeetingState())
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(MeetingState(phase: .content, title: "Client meeting"))
        try await eventually { viewModel.state.title == "Client meeting" }
        viewModel.send(.toggleTask(taskId: "t1"))
        viewModel.send(.addTask(title: "x"))
        viewModel.send(.addSuggestion(transcriptId: "tr1", actionItemId: 2))
        XCTAssertEqual(
            model.actions,
            [.toggleTask(taskId: "t1"), .addTask(title: "x"), .addSuggestion(transcriptId: "tr1", actionItemId: 2)]
        )
    }

    @MainActor
    func testARefusedTaskComesBackIntoAnEmptyFieldAndNotOverANewOne() async {
        for (typed, refused, expected) in [
            ("", "Call Eva", "Call Eva"), ("Write", "Call Eva", "Write"), ("", nil, "")
        ] {
            let model = ScriptedMeetingScreenModel(state: MeetingState(phase: .content, working: true))
            let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})
            var draft = MeetingTaskDraft()
            draft.text = "Call Eva"
            let title = draft.send() ?? ""
            viewModel.send(.addTask(title: title))
            let adding = Task { @MainActor in await viewModel.refusedTask() }
            try? await Task.sleep(for: .milliseconds(150))
            XCTAssertEqual(model.actions, [.addTask(title: "Call Eva")])
            draft.text = typed
            model.publish(MeetingState(phase: .content, refusedTask: refused))
            draft.takeBack(await adding.value)
            XCTAssertEqual(draft.text, expected)
        }
    }

    @MainActor
    func testAMeetingsWriteOnItsWayIsTheOneTheModelSaysRunsNow() {
        let model = ScriptedMeetingScreenModel(state: MeetingState())
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})

        XCTAssertFalse(viewModel.isWriting)
        model.publish(MeetingState(phase: .content, working: true))
        XCTAssertTrue(viewModel.isWriting)
        model.publish(MeetingState(phase: .content))
        XCTAssertFalse(viewModel.isWriting)
    }

    @MainActor
    func testEveryEffectOfTheMeetingReachesTheRouterOnceInOrder() async throws {
        let router = RouterSpy()
        let model = ScriptedMeetingScreenModel(state: MeetingState())
        let viewModel = MeetingViewModel(model: model, router: router, pageRefused: {})
        model.emit(.showTask(taskId: "t1"))
        model.emit(.showRecording(recordingId: "r1"))
        model.emit(.showNotes(eventId: "e1"))
        model.emit(.showDetails(eventId: "e1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls.count == 4 }
        XCTAssertEqual(router.calls, ["task:t1", "transcript:r1", "notes:e1", "details:e1"])
    }

    @MainActor
    func testTheMeetingSaysOnceThatTheServerRefusedThePage() async throws {
        var refusals = 0
        let model = ScriptedMeetingScreenModel(state: MeetingState())
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: { refusals += 1 })
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.publish(MeetingState(phase: .content, title: "Client meeting"))
        try await eventually { viewModel.state.title == "Client meeting" }
        XCTAssertEqual(refusals, 0)

        model.publish(
            MeetingState(phase: .error, failure: .unauthorized, inSpace: true, readOnly: true, pageRefused: true)
        )
        try await eventually { refusals == 1 }
        model.publish(
            MeetingState(
                phase: .error,
                failure: .unauthorized,
                refreshing: true,
                inSpace: true,
                readOnly: true,
                pageRefused: true
            )
        )
        try await eventually { viewModel.state.refreshing }
        XCTAssertEqual(refusals, 1)
    }

    @MainActor
    func testTheMeetingSaysThatTheServerRefusedAPageTheModelAlreadyHeldWhenObservationStarted() async throws {
        var refusals = 0
        let model = ScriptedMeetingScreenModel(
            state: MeetingState(phase: .error, failure: .unauthorized, inSpace: true, readOnly: true, pageRefused: true)
        )
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: { refusals += 1 })
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        try await eventually { refusals == 1 }
    }

    @MainActor
    func testTheMeetingRefreshAsksTheModelToRefresh() async {
        let model = ScriptedMeetingScreenModel(state: MeetingState(phase: .content))
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})
        await viewModel.refresh()
        XCTAssertEqual(model.actions, [.refresh])
    }

    @MainActor
    func testMeetingRefreshLastsWhileTheModelIsRefreshing() async throws {
        let model = ScriptedMeetingScreenModel(state: MeetingState(phase: .content, refreshing: true))
        let viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})
        let flag = RefreshFlag()
        let refresh = Task { @MainActor in
            await viewModel.refresh()
            flag.finished = true
        }
        defer { refresh.cancel() }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.refresh])
        XCTAssertFalse(flag.finished, "A pull to refresh lasts while the page refreshes")
        model.publish(MeetingState(phase: .content, refreshing: false))
        try await eventually { flag.finished }
    }

    @MainActor
    func testReleasingTheMeetingViewModelReleasesItsModel() {
        weak var weakModel: ScriptedMeetingScreenModel?
        var viewModel: MeetingViewModel?
        do {
            let model = ScriptedMeetingScreenModel(state: MeetingState())
            weakModel = model
            viewModel = MeetingViewModel(model: model, router: RouterSpy(), pageRefused: {})
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }
}
