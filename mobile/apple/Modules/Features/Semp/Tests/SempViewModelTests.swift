import CoreKit
import XCTest

@testable import SempFeature

/// A router that records what the screens asked for.
@MainActor
final class SempRouterSpy: SempRouting {

    enum Call: Equatable {
        case history
        case newChat
        case thread(String, String?)
        case chat(String, String)
        case run(String, String?, String? = nil)
        case approvals
        case status
        case item(String, String?, String? = nil)
        case changes(String, String?, String? = nil)
        case project(String, String? = nil)
        case mailbox(String)
        case itemThread(String, String, String?)
    }

    private(set) var calls: [Call] = []

    func showHistory() { calls.append(.history) }
    func showNewChat() { calls.append(.newChat) }
    func showThread(threadId: String, title: String?) {
        calls.append(.thread(threadId, title))
    }
    func showChat(threadId: String, messageId: String) { calls.append(.chat(threadId, messageId)) }
    func showRun(runId: String, messageId: String?, spaceId: String?) {
        calls.append(.run(runId, messageId, spaceId))
    }
    func showApprovals() { calls.append(.approvals) }
    func showStatus() { calls.append(.status) }
    func showItem(itemId: String, databaseKey: String?, spaceId: String?) {
        calls.append(.item(itemId, databaseKey, spaceId))
    }
    func showChanges(itemId: String, databaseKey: String?, spaceId: String?) {
        calls.append(.changes(itemId, databaseKey, spaceId))
    }
    func showProject(projectId: String, spaceId: String?) { calls.append(.project(projectId, spaceId)) }
    func showMailbox(mailboxId: String) { calls.append(.mailbox(mailboxId)) }
    func showItemThread(inboxItemId: String, title: String, meta: String?) {
        calls.append(.itemThread(inboxItemId, title, meta))
    }
}

/// The feature ViewModels republish their model's state, forward intents and route effects, and release their model.
final class SempViewModelTests: XCTestCase {

    // MARK: - Thread
    @MainActor
    func testTheThreadStartsFromTheModelsStateAndRepublishesChanges() async throws {
        let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .loading))
        let viewModel = SempThreadViewModel(model: model, router: SempRouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }

        model.publish(SempThreadState(phase: .ready, entries: [SempEntry(id: "u1", role: .user, text: "Hi")]))
        try await eventually { viewModel.state.entries.count == 1 }
        model.publish(SempThreadState(phase: .failure(.unavailable)))
        try await eventually { viewModel.state.phase == .failure(.unavailable) }
        observer.cancel()
    }

    @MainActor
    func testEveryThreadEffectIsRoutedAndEveryIntentForwarded() async throws {
        let model = ScriptedSempThreadScreenModel(
            state: SempThreadState(phase: .ready),
            effects: [
                .openRun(runId: "r", messageId: "m", spaceId: nil),
                .openRun(runId: "h", messageId: nil, spaceId: "s1"),
                .openItem(itemId: "i", databaseKey: "tasks"),
                .openItem(itemId: "j", databaseKey: "projects", spaceId: "s1"),
                .showChanges(itemId: "n", databaseKey: "pages"),
                .openApprovals,
                .openStatus,
                .openHistory,
                .openNewChat
            ]
        )
        let router = SempRouterSpy()
        let viewModel = SempThreadViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 9 }
        observer.cancel()
        XCTAssertEqual(
            router.calls,
            [
                .run("r", "m"), .run("h", nil, "s1"), .item("i", "tasks"), .item("j", "projects", "s1"),
                .changes("n", "pages"), .approvals, .status, .history, .newChat
            ]
        )
        viewModel.send(.send("Hi"))
        viewModel.retry()
        viewModel.refresh()
        XCTAssertEqual(model.actions, [.send("Hi"), .retry, .refresh])
    }

    // MARK: - History
    @MainActor
    func testTheHistoryRoutesAThreadTheApprovalsAndANewChat() async throws {
        let row = SempChatRow(id: "t1", type: .tick, title: "Weekly", lastActivityAt: "2026-10-21T13:21:00.000Z")
        let model = ScriptedSempChatsScreenModel(
            state: SempChatsState(phase: .ready, rows: [row]),
            effects: [.openThread(row), .openApprovals, .openNewChat]
        )
        let router = SempRouterSpy()
        let viewModel = SempChatsViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 3 }
        observer.cancel()
        XCTAssertEqual(router.calls, [.thread("t1", "Weekly"), .approvals, .newChat])
        viewModel.send(.setQuery("faktura"))
        viewModel.retry()
        XCTAssertEqual(model.actions, [.setQuery("faktura"), .retry])
    }

    // MARK: - Status
    @MainActor
    func testTheStatusRoutesTheChatTheThreadTheProjectAndTheMailbox() async throws {
        let model = ScriptedSempStatusScreenModel(
            state: SempStatusState(phase: .ready),
            effects: [
                .openChat(threadId: "t", messageId: "m"),
                .openThread(threadId: "h"),
                .openProject(projectId: "p"),
                .openProject(projectId: "q", spaceId: "s1"),
                .openMailbox(mailboxId: "mb")
            ]
        )
        let router = SempRouterSpy()
        let viewModel = SempStatusViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 5 }
        observer.cancel()
        XCTAssertEqual(
            router.calls,
            [.chat("t", "m"), .thread("h", nil), .project("p"), .project("q", "s1"), .mailbox("mb")]
        )
        viewModel.send(.fix(issueId: "p1"))
        XCTAssertEqual(model.actions, [.fix(issueId: "p1")])
    }

    // MARK: - Run
    @MainActor
    func testTheRunRoutesTheThreadAndTheApprovals() async throws {
        let model = ScriptedSempRunScreenModel(
            state: SempRunState(phase: .ready),
            effects: [.openThread(threadId: "t"), .openApprovals]
        )
        let router = SempRouterSpy()
        let viewModel = SempRunViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 2 }
        observer.cancel()
        XCTAssertEqual(router.calls, [.thread("t", nil), .approvals])
        viewModel.send(.retryRun)
        XCTAssertEqual(model.actions, [.retryRun])
    }

    // MARK: - Approvals
    @MainActor
    func testTheApprovalsRouteTheThreadAndTheRun() async throws {
        let model = ScriptedSempApprovalsScreenModel(
            state: SempApprovalsState(phase: .ready),
            effects: [
                .openThread(threadId: "t"),
                .openRun(runId: "r", spaceId: nil),
                .openRun(runId: "q", spaceId: "s1")
            ]
        )
        let router = SempRouterSpy()
        let viewModel = SempApprovalsViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 3 }
        observer.cancel()
        XCTAssertEqual(router.calls, [.thread("t", nil), .run("r", nil), .run("q", nil, "s1")])
        viewModel.send(.decide(approvalId: "a", approve: true))
        XCTAssertEqual(model.actions, [.decide(approvalId: "a", approve: true)])
    }

    // MARK: - Proposed instructions
    @MainActor
    func testEachAnswerToAProposalSendsItsActionOnce() {
        let cases: [(accept: Bool, action: SempProjectAgentAction)] = [
            (true, .acceptProposal), (false, .discardProposal)
        ]
        for (accept, action) in cases {
            let model = ScriptedSempProjectAgentScreenModel(state: Self.proposing())
            let viewModel = SempProjectAgentViewModel(model: model, router: SempRouterSpy())
            proposalSection(viewModel)?.decide(accept: accept)
            XCTAssertEqual(model.actions, [action])
        }
    }

    @MainActor
    func testAProposalIsNotAnsweredWhileAnAnswerRunsOrAPartIsHalfTyped() {
        let cases: [(state: SempProjectAgentState, isBlocked: Bool)] = [
            (Self.proposing(answering: true), false),
            (Self.proposing(), true)
        ]
        for (state, isBlocked) in cases {
            let model = ScriptedSempProjectAgentScreenModel(state: state)
            let viewModel = SempProjectAgentViewModel(model: model, router: SempRouterSpy())
            let section = proposalSection(viewModel, isBlocked: isBlocked)
            XCTAssertEqual(section?.offersAnswer, false)
            section?.decide(accept: true)
            section?.decide(accept: false)
            XCTAssertEqual(model.actions, [])
        }
    }

    @MainActor
    func testAProposalStaysAfterAFailedAnswer() async throws {
        let model = ScriptedSempProjectAgentScreenModel(state: Self.proposing())
        let viewModel = SempProjectAgentViewModel(model: model, router: SempRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        proposalSection(viewModel)?.decide(accept: true)
        var failed = Self.proposing()
        failed.changeFailed = true
        model.publish(failed)

        try await eventually { viewModel.state.changeFailed }
        XCTAssertEqual(proposalSection(viewModel)?.proposal.text, "Help at home.")
        XCTAssertEqual(proposalSection(viewModel)?.offersAnswer, true)
    }

    @MainActor
    func testWithoutAProposalThereIsNoSection() {
        let viewModel = SempProjectAgentViewModel(
            model: ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready)),
            router: SempRouterSpy()
        )
        XCTAssertNil(proposalSection(viewModel))
    }

    @MainActor
    private func proposalSection(
        _ viewModel: SempProjectAgentViewModel,
        isBlocked: Bool = false
    ) -> SempProposalSection? {
        SempProposalSection.of(viewModel.state, isBlocked: isBlocked) { viewModel.answerProposal(accept: $0) }
    }

    private static func proposing(answering: Bool = false) -> SempProjectAgentState {
        SempProjectAgentState(
            phase: .ready,
            proposed: SempProposedText(text: "Help at home.", savedByName: "Lucie"),
            answeringProposal: answering
        )
    }

    // MARK: - Project agent
    @MainActor
    func testTheProjectAgentRoutesATaskThreadAndARun() async throws {
        let model = ScriptedSempProjectAgentScreenModel(
            state: SempProjectAgentState(phase: .ready),
            effects: [.openThread(threadId: "t"), .openRun(runId: "r", messageId: "m")]
        )
        let router = SempRouterSpy()
        let viewModel = SempProjectAgentViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 2 }
        observer.cancel()
        XCTAssertEqual(router.calls, [.thread("t", nil), .run("r", "m")])
        viewModel.send(.task(.saveForm(name: "Weekly", task: "Sum up", rule: .interval(minutes: 60))))
        XCTAssertEqual(
            model.actions,
            [.task(.saveForm(name: "Weekly", task: "Sum up", rule: .interval(minutes: 60)))]
        )
    }

    @MainActor
    func testASectionThatWasLeftShowsWhatTheModelHoldsAfterIt() {
        let model = ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready))
        let viewModel = SempProjectAgentViewModel(model: model, router: SempRouterSpy())
        let newer = SempSections(purpose: "", allowed: "- theirs", notAllowed: "", general: "")
        model.publish(SempProjectAgentState(phase: .ready, sections: newer))

        XCTAssertEqual(viewModel.save(.allowed, from: "- read", text: "- write"), "- theirs")

        XCTAssertEqual(model.actions, [.saveSection(.allowed, from: "- read", text: "- write")])
    }

    // MARK: - Bubble
    @MainActor
    func testTheBubbleForwardsADropAndRoutesTheThreadOfAnInboxItem() async throws {
        let model = ScriptedSempBubbleScreenModel(
            state: SempBubbleState(badge: 2),
            effects: [.openItemThread(inboxItemId: "i", title: "Call", meta: "today")]
        )
        let router = SempRouterSpy()
        let viewModel = SempBubbleViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }

        try await eventually { router.calls.count == 1 }
        observer.cancel()
        XCTAssertEqual(router.calls, [.itemThread("i", "Call", "today")])
        XCTAssertEqual(viewModel.state.badge, 2)
        let target = SempTarget(kind: .task, title: "Send invoice", itemId: "i1", databaseId: "d1")
        viewModel.drop(target)
        viewModel.refresh()
        XCTAssertEqual(model.actions, [.drop(target), .refresh])
    }

    // MARK: - Lifetime
    @MainActor
    func testReleasingAViewModelReleasesItsModel() {
        weak var weakModel: ScriptedSempThreadScreenModel?
        var viewModel: SempThreadViewModel?
        do {
            let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
            weakModel = model
            viewModel = SempThreadViewModel(model: model, router: SempRouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
    }

    // MARK: - Waiting
    @MainActor
    private func eventually(timeout: TimeInterval = 5, _ condition: @MainActor () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { return XCTFail("The condition did not hold in time") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}

/// The bar of changes stands over the page of the marked item alone.
final class SempChangesBarViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheBarOfChangesStandsOnlyOverTheMarkedPageAndEndsTheMarksWhenThatPageGoes() {
        let model = ScriptedSempReviewScreenModel(state: SempReviewState(phase: .ready, itemId: "i1"))
        let viewModel = SempChangesBarViewModel(model: model)

        XCTAssertTrue(viewModel.isOver("i1"))
        XCTAssertFalse(viewModel.isOver("i2"))
        XCTAssertFalse(viewModel.isOver(nil))

        // Another page going is not the marked one's: the marks can be set before their page opens.
        viewModel.left("i2")
        viewModel.left(nil)
        XCTAssertEqual(model.actions, [])
        viewModel.left("i1")
        XCTAssertEqual(model.actions, [.left(itemId: "i1")])
    }

    @MainActor
    func testTheBarOfChangesFollowsTheMarksOfTheSharedModel() async throws {
        let model = ScriptedSempReviewScreenModel(state: SempReviewState(phase: .hidden, itemId: nil))
        let viewModel = SempChangesBarViewModel(model: model)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        let deadline = Date().addingTimeInterval(5)
        while model.observations == 0 && Date() < deadline { await Task.yield() }

        model.publish(SempReviewState(phase: .ready, itemId: "i1"))

        while !viewModel.isOver("i1") && Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(viewModel.isOver("i1"))
    }
}
