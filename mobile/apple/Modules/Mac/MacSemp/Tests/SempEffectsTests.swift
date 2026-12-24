import CoreKit
import MacKit
@testable import MacSemp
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
            models.sempApprovals = { _, _ in model }
            let page = try shown(.semp(.approvals), placement)
            await page.check(model, [
                (.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current)),
                (.openRun(runId: "r", spaceId: nil), .open(.semp(.run(id: "r", messageId: nil)), disposition))
            ])
            page.close()
        }
    }

    func testARunOfASpaceOpensNothing() async throws {
        let approvals = ScriptedSempApprovalsScreenModel(state: SempApprovalsState(phase: .ready))
        models.sempApprovals = { _, _ in approvals }
        let requests = try shown(.semp(.approvals))
        await requests.until { approvals.observations > 0 }
        approvals.emit(.openRun(runId: "r", spaceId: "s"))
        await requests.check(approvals, [(.openThread(threadId: "t"), .open(.semp(.thread(id: "t")), .current))])
        requests.close()

        let thread = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in thread }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let conversation = try shown(.semp(.latest), .panel)
        await conversation.until { thread.observations > 0 }
        thread.emit(.openRun(runId: "r", messageId: "m", spaceId: "s"))
        await conversation.check(thread, [(.openStatus, .open(.semp(.status), .current))])
        conversation.close()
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
            (.openItem(itemId: "i", databaseKey: "tasks"), .open(.item(id: "i", databaseKey: "tasks"), .peek)),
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
