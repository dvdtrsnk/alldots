import CoreKit
import MacKit
@testable import MacSemp
import SwiftUI
import XCTest

/// Where the pages of Semp go, and that their writes outlive them.
@MainActor
final class SempEffectsTests: XCTestCase {

    private let models = ScriptedScreenModelFactory()

    private func shown(_ destination: MacDestination, _ placement: MacPagePlacement = .tab) throws -> ShownPage {
        try ShownPage(MacSempPages.view(for: destination, models: models), placement: placement)
    }

    // MARK: - Pages
    func testTheStatusGoesToWhatAProblemIsAbout() async throws {
        let model = ScriptedSempStatusScreenModel(state: SempStatusState(phase: .ready))
        models.sempStatus = { model }
        let page = try shown(.semp(.status))
        await page.check(model, [
            (.openChat(threadId: "c", messageId: "m"), .open(.semp(.thread(id: "c")), .current)),
            (.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current)),
            (.openProject(projectId: "p"), .open(.project(id: "p"), .current)),
            (.openMailbox(mailboxId: "b"), .open(.settings(.internetAccount(id: "b")), .current))
        ])
        page.close()
    }

    func testARunGoesToItsThreadAndItsRequests() async throws {
        let model = ScriptedSempRunScreenModel(state: SempRunState(phase: .loading))
        models.sempRun = { _, _ in model }
        let page = try shown(.semp(.run(id: "r", messageId: nil)))
        await page.check(model, [
            (.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current)),
            (.openApprovals, .open(.semp(.approvals), .current))
        ])
        page.close()
    }

    func testARequestOpensItsRunBesideATabAndInPlaceInThePanel() async throws {
        for (placement, disposition) in [(MacPagePlacement.tab, MacDisposition.peek), (.panel, .current)] {
            let model = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(phase: .ready))
            models.sempApprovals = { model }
            let page = try shown(.semp(.approvals), placement)
            await page.check(model, [
                (.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current)),
                (.openRun(runId: "r", spaceId: nil), .open(.semp(.run(id: "r", messageId: nil)), disposition))
            ])
            page.close()
        }
    }

    // MARK: - Shared projects
    func testARequestTheStatusAndAConversationOpenInTheTenantTheyName() async throws {
        let approvals = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(phase: .ready))
        models.sempApprovals = { approvals }
        let requests = try shown(.semp(.approvals))
        await requests.check(approvals, [
            (
                .openRun(runId: "r", spaceId: "s"),
                .open(.semp(.run(id: "r", messageId: nil, spaceId: "s")), .peek)
            )
        ])
        requests.close()

        let status = ScriptedSempStatusScreenModel(state: SempStatusState(phase: .ready))
        models.sempStatus = { status }
        let overview = try shown(.semp(.status))
        await overview.check(status, [
            (.openProject(projectId: "p", spaceId: "s"), .open(.project(id: "p", spaceId: "s"), .current))
        ])
        overview.close()

        let thread = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in thread }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let conversation = try shown(.semp(.latest), .panel)
        await conversation.check(thread, [
            (
                .openRun(runId: "r", messageId: "m", spaceId: "s"),
                .open(.semp(.run(id: "r", messageId: "m", spaceId: "s")), .current)
            ),
            (
                .openItem(itemId: "i", databaseKey: "tasks", spaceId: "s"),
                .showPage(.item(id: "i", databaseKey: "tasks", spaceId: "s"))
            )
        ])
        conversation.close()
    }

    func testALinkInAnAnswerAndTheMenuOfAChangeOpenInTheTenantOfTheirCard() {
        let changes = [
            SempChangeCard(
                itemId: "i", databaseId: "d", databaseKey: "tasks", kind: .task, change: .updated, label: "T",
                active: true, spaceId: "s"
            ),
            SempChangeCard(
                itemId: "j", databaseId: "d", databaseKey: "tasks", kind: .task, change: .updated, label: "U",
                active: true
            )
        ]
        XCTAssertEqual(changes.map(\.destination), [
            .item(id: "i", databaseKey: "tasks", spaceId: "s"), .item(id: "j", databaseKey: "tasks")
        ])
        XCTAssertEqual(changes.spaceIds, ["i": "s"])
        let text = SempMessageText(
            text: "", isMarkdown: true, databaseKeys: ["i": "tasks", "j": "tasks"], spaceIds: changes.spaceIds
        )
        XCTAssertEqual(
            ["i", "j"].compactMap { URL(string: "alldots://items/\($0)").flatMap(SempLink.init) }.map(text.destination),
            [.item(id: "i", databaseKey: "tasks", spaceId: "s"), .item(id: "j", databaseKey: "tasks")]
        )
    }

    func testTheAgentOfASharedProjectOpensItsRunsThereAndGivesSempTheProjectWithItsTenant() async throws {
        let model = ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(
            phase: .ready, projectName: "Web"
        ))
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.sempProjectAgent = { _ in model }
            space.sempRun = { _, _ in
                ScriptedSempRunScreenModel(state: SempRunState(phase: .ready, run: Self.run))
            }
            return space
        }
        let page = try shown(.projectAgent(projectId: "p", spaceId: "s"))
        await page.check(model, [
            (
                .openRun(runId: "r", messageId: "m"),
                .open(.semp(.run(id: "r", messageId: "m", spaceId: "s")), .peek)
            )
        ])
        page.close()

        let agent = try await subject(of: .projectAgent(projectId: "p", spaceId: "s"))
        XCTAssertEqual(agent, SempTarget(kind: .project, title: "Web", itemId: "p", spaceId: "s"))
        let run = try await subject(of: .semp(.run(id: "r1", messageId: nil, spaceId: "s")))
        XCTAssertNil(run)
    }

    func testASharedProjectThatFailsToAnswerIsNamedAboveTheRequests() async throws {
        for unavailable in [["Cottage"], []] {
            let model = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(
                phase: .ready, unavailableSpaces: unavailable
            ))
            models.sempApprovals = { model }
            let page = try shown(.semp(.approvals))
            defer { page.close() }
            await page.until { model.observations > 0 }
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(
                page.identifiers().contains(MacSempIdentifiers.spacesUnavailable), !unavailable.isEmpty
            )
        }
    }

    func testOnlyARequestOfASharedProjectNamesItWithItsMark() async throws {
        let mark = Bundle(for: SempInstructionsWork.self)
            .localizedString(forKey: "project.shared", value: nil, table: nil)
        for spaceName in ["Cottage", nil] {
            let model = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(
                phase: .ready, items: [SempApprovalItem(id: "a", spaceName: spaceName)]
            ))
            models.sempApprovals = { model }
            let page = try shown(.semp(.approvals))
            defer { page.close() }
            await page.until { page.identifiers().contains(MacSempIdentifiers.approvalPrefix + "a") }
            XCTAssertEqual(page.labels().contains { $0.contains("Cottage") }, spaceName != nil)
            XCTAssertEqual(page.labels().contains { $0.contains(mark) }, spaceName != nil)
        }
    }

    func testOnlyTheRunOfASharedProjectShowsWhatItAnswered() async throws {
        let state = SempRunState(phase: .ready, run: SempRunView(
            id: "r1", title: "Overview", display: .done, trigger: .user, threadId: nil, projectName: nil,
            startedAt: "2026-12-21T13:24:02.000Z", durationMs: nil, approvalCount: 1, pendingApprovalCount: 0,
            errorSummary: nil, result: "Done", canRetry: false, totalCostUsd: 0, costIsEstimate: false, usage: []
        ))
        models.sempRun = { _, _ in ScriptedSempRunScreenModel(state: state) }
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.sempRun = { _, _ in ScriptedSempRunScreenModel(state: state) }
            return space
        }
        for spaceId in ["s", nil] {
            let page = try shown(.semp(.run(id: "r1", messageId: nil, spaceId: spaceId)))
            defer { page.close() }
            await page.until { page.identifiers().contains(MacSempIdentifiers.run) }
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(page.identifiers().contains(MacSempIdentifiers.runResult), spaceId != nil)
            XCTAssertEqual(page.identifiers().contains(MacSempIdentifiers.runApprovals), spaceId == nil)
        }
    }

    func testAHandOffAsksForItsRun() async throws {
        var sent: [SempThreadAction] = []
        let card = SempHandoffCard(
            state: .done, spaceId: "s", spaceName: "Cottage", projectName: "Roof", runId: "r", result: "Done"
        )
        let entry = SempEntry(id: "m", role: .system, text: nil, handoff: card)
        let view = SempEntryView(
            entry: entry, isLast: true, isAsking: false, databaseKeys: [:], spaceIds: [:]
        ) { sent.append($0) }
        let page = try ShownPage(AnyView(view))
        defer { page.close() }
        await page.until { page.identifiers().contains(MacSempIdentifiers.handoffRun) }
        page.press(MacSempIdentifiers.handoffRun)
        await page.until { !sent.isEmpty }
        XCTAssertEqual(sent, [.open(.handoffRun(messageId: "m"))])
    }

    private static let run = SempRunView(
        id: "r1", title: "Overview", display: .done, trigger: .user, threadId: nil, projectName: nil,
        startedAt: "2026-12-21T13:24:02.000Z", durationMs: nil, approvalCount: 0, pendingApprovalCount: 0,
        errorSummary: nil, canRetry: false, totalCostUsd: 0, costIsEstimate: false, usage: []
    )

    /// What the page says it is about, after it had the time to.
    private func subject(of destination: MacDestination) async throws -> SempTarget? {
        let context = MacPageContext(destination: destination, placement: .tab)
        let page = try XCTUnwrap(MacSempPages.view(for: destination, models: models))
        let shown = try ShownPage(AnyView(page.environment(\.macPageContext, context)))
        defer { shown.close() }
        for _ in 0..<100 where context.subject == nil { try await Task.sleep(for: .milliseconds(10)) }
        return context.subject
    }

    func testTheAgentOfAProjectOpensItsThreadsAndRuns() async throws {
        let model = ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .loading))
        models.sempProjectAgent = { _ in model }
        let page = try shown(.projectAgent(projectId: "p"))
        await page.check(model, [
            (.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current)),
            (.openRun(runId: "r", messageId: "m"), .open(.semp(.run(id: "r", messageId: "m")), .peek))
        ])
        page.close()
    }

    func testTheChatsInThePanelOpenAConversation() async throws {
        let model = ScriptedSempChatsScreenModel(state: SempChatsState(phase: .ready, rows: [.preview]))
        models.sempChats = { model }
        let page = try shown(.semp(.chats), .panel)
        await page.check(model, [
            (.openThread(.preview), .open(.semp(.thread(id: "t1", title: "Plan for today")), .current)),
            (.openApprovals, .open(.semp(.approvals), .current)), (.openNewChat, .open(.semp(.new), .current))
        ])
        page.close()
    }

    func testAConversationOpensWhatItIsAbout() async throws {
        let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in model }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let page = try shown(.semp(.latest), .panel)
        await page.check(model, [
            (.openRun(runId: "r", messageId: nil, spaceId: nil), .open(.semp(.run(id: "r", messageId: nil)), .current)),
            (.openItem(itemId: "i", databaseKey: "tasks"), .showPage(.item(id: "i", databaseKey: "tasks"))),
            (.showChanges(itemId: "i", databaseKey: "tasks"), .showPage(.item(id: "i", databaseKey: "tasks"))),
            (.openApprovals, .open(.semp(.approvals), .current)), (.openStatus, .open(.semp(.status), .current)),
            (.openHistory, .open(.semp(.chats), .current))
        ])
        page.close()
    }

    // MARK: - Writing
    func testAWriteKeepsThePageUntilTheStateSaysItIsOverWhateverTheLimit() async throws {
        let run = SempRunState(phase: .ready, retrying: true)
        let model = ScriptedSempRunScreenModel(state: run)
        var store: ScreenStore<SempRunState, SempRunAction, SempRunEffect>? = ScreenStore(model)
        weak var kept = store
        store?.write(.retryRun, atMost: .milliseconds(20)) { $0.retrying }
        store = nil
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertNotNil(kept)
        model.publish(SempRunState(phase: .ready))
        for _ in 0..<200 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(kept)
    }

    func testADecisionIsKeptUntilItsRequestSaysItIsOver() {
        let cases: [(SempDecisionState, Bool)] = [
            (.pending, false), (.approving, true), (.rejecting, true), (.queued, false), (.executed, false)
        ]
        for (decision, isSending) in cases {
            let items = [SempApprovalItem(id: "a1", decision: decision)]
            XCTAssertEqual(items.isSendingDecision(on: "a1"), isSending, "\(decision)")
        }
        XCTAssertNil([SempApprovalItem]().isSendingDecision(on: "a1"), "another tab does not list it")
    }

    func testAFixOutlivesThePageUntilItsProblemIsGoneOrNotBusyAnyMore() async throws {
        func state(busy: Bool) -> SempStatusState {
            SempStatusState(phase: .ready, issues: [SempIssue(
                id: "i", category: "c", critical: false, title: "T", text: "", since: nil, mergedCount: 1,
                projectName: nil, fix: nil, link: nil, busy: busy, fixFailed: !busy
            )])
        }
        for over in [state(busy: false), SempStatusState(phase: .ready)] {
            let model = ScriptedSempStatusScreenModel(state: state(busy: true))
            var store: ScreenStore<SempStatusState, SempStatusAction, SempStatusEffect>? = ScreenStore(model)
            weak var kept = store
            store?.fix("i")
            store = nil
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(kept)
            XCTAssertEqual(model.actions, [.fix(issueId: "i")])
            model.publish(over)
            for _ in 0..<200 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(kept)
        }
    }

    func testAWriteOutlivesThePageForAsLongAsARequestMayTake() async throws {
        let model = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(phase: .ready))
        var store: ScreenStore<SempApprovalsState, SempApprovalsAction, SempApprovalsEffect>? = ScreenStore(model)
        weak var kept = store
        store?.write(.decide(approvalId: "a", approve: true), atMost: .milliseconds(600))
        store = nil
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertNotNil(kept)
        XCTAssertEqual(model.actions, [.decide(approvalId: "a", approve: true)])
        for _ in 0..<200 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(kept)
    }
}

// MARK: - Undo
extension SempEffectsTests {

    func testAnUndoReachesTheModelAndKeepsThePageUntilTheReplyIsTakenBack() async throws {
        func state(_ phase: SempUndoPhase) -> SempThreadState {
            let reply = SempEntry(id: "m", role: .assistant, text: "Done", undo: SempUndo(phase: phase))
            return SempThreadState(phase: .ready, entries: [reply])
        }
        let model = ScriptedSempThreadScreenModel(state: state(.undoing))
        var store: ScreenStore<SempThreadState, SempThreadAction, SempThreadEffect>? = ScreenStore(model)
        weak var kept = store
        store?.revert("m")
        store = nil
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertNotNil(kept)
        XCTAssertEqual(model.actions, [.revert(messageId: "m")])
        model.publish(state(.undone))
        for _ in 0..<200 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(kept)
    }
}
