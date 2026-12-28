import CoreKit
import MacKit
@testable import MacMail
import XCTest

@MainActor
final class MailWorkspaceTests: XCTestCase {

    // MARK: - Properties
    private var lists: [ScriptedMailThreadsScreenModel] = []
    private var conversations: [(id: String, model: ScriptedMailThreadScreenModel)] = []
    private var observations: [Task<Void, Never>] = []

    override func tearDown() {
        observations.forEach { $0.cancel() }
        observations = []
    }

    private func workspace(_ rows: [MailThreadItem], delay: Duration = .milliseconds(10)) -> MailWorkspace {
        let models = ScriptedScreenModelFactory()
        models.mailThreads = { [unowned self] _ in
            let model = ScriptedMailThreadsScreenModel(state: MailThreadsState(phase: .content, threads: rows))
            lists.append(model)
            return model
        }
        models.mailThread = { [unowned self] id in
            let model = ScriptedMailThreadScreenModel(state: MailThreadState(phase: .content))
            conversations.append((id, model))
            return model
        }
        return MailWorkspace(place: MailPlace(), models: models, openingDelay: delay)
    }

    /// Publishes `rows` as the page sees them: the store follows its model and the page tells the workspace.
    private func publish(
        _ rows: [MailThreadItem],
        filter: MailListFilter = .all,
        phase: MailThreadsPhase = .content,
        refreshing: Bool = false,
        to workspace: MailWorkspace
    ) async throws {
        let old = workspace.threads.state
        let store = workspace.threads
        if observations.isEmpty { observations.append(Task { await store.observe() }) }
        while lists[lists.count - 1].observations == 0 { await Task.yield() }
        let state = MailThreadsState(phase: phase, refreshing: refreshing, threads: rows, filter: filter)
        lists[lists.count - 1].publish(state)
        for _ in 0..<1000 where workspace.threads.state != state { await Task.yield() }
        XCTAssertEqual(workspace.threads.state, state)
        workspace.listChanged(from: old, to: state)
    }

    private let rows = ["a", "b", "c"].map { MailThreadItem.row($0, unread: true) }

    // MARK: - Opening
    func testAClickOpensTheThreadAtOnceAndSeveralSelectedOnesKeepTheOpenOne() {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        XCTAssertEqual(workspace.open?.id, "b")
        workspace.click("c", modifiers: .command)
        XCTAssertEqual(workspace.targets, ["b", "c"])
        XCTAssertEqual(conversations.map(\.id), ["b"])
        workspace.click("b", modifiers: [])
        XCTAssertEqual(conversations.map(\.id), ["b"])
    }

    func testTheArrowsOpenOnlyTheThreadTheyRestOn() async throws {
        let workspace = workspace(rows, delay: .milliseconds(40))
        for _ in 0..<3 {
            workspace.cursor.move(1, in: rows.map(\.id))
            workspace.moved()
        }
        XCTAssertNil(workspace.open)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(conversations.map(\.id), ["c"])
        XCTAssertEqual(workspace.open?.id, "c")
    }

    func testAnotherListStartsWithNothingSelected() {
        let workspace = workspace(rows)
        workspace.click("a", modifiers: [])
        workspace.show(MailPlace(start: MailListStart(box: .flagged), title: "Flagged"))
        XCTAssertEqual(lists.count, 2)
        XCTAssertNil(workspace.open)
        XCTAssertEqual(workspace.targets, [])
        workspace.show(workspace.place)
        XCTAssertEqual(lists.count, 2)
        XCTAssertNotEqual(MailPlace.drafts, MailPlace())
    }

    // MARK: - Changes of the list
    func testAThreadThatReadingTakesOutOfTheListStaysInItsPlaceWhileItIsOpen() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        try await publish([rows[0], rows[2]], to: workspace)
        XCTAssertEqual(workspace.rows.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(workspace.rows[1].unread, false)
        XCTAssertEqual(workspace.targets, ["b"])
        XCTAssertEqual(conversations.map(\.id), ["b"])
        workspace.setRead(["b"], false)
        workspace.setFlagged(["b"], true)
        XCTAssertTrue(workspace.rows[1].unread && workspace.rows[1].flagged)
        workspace.click("c", modifiers: [])
        XCTAssertEqual(workspace.rows.map(\.id), ["a", "c"])
    }

    func testAKeptRowIsAsItWasAfterItsMarkWasRefusedAndNotAfterItWentThrough() async throws {
        for isRefused in [true, false] {
            let workspace = workspace(rows)
            workspace.click("b", modifiers: [])
            try await publish([rows[0], rows[2]], to: workspace)
            workspace.setRead(["b"], false)
            workspace.setFlagged(["b"], true)
            if !isRefused {
                try await publish([rows[0], rows[2]], refreshing: true, to: workspace)
                try await publish([rows[0], rows[2]], to: workspace)
            }
            workspace.refused()
            XCTAssertEqual(workspace.rows[1].unread, !isRefused)
            XCTAssertEqual(workspace.rows[1].flagged, !isRefused)
            observations.forEach { $0.cancel() }
            observations = []
        }
    }

    func testTheNextThreadOpensInPlaceOfAMovedOne() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        workspace.move(["b"], .archive)
        XCTAssertEqual(lists[0].actions, [.move(threadIds: ["b"], .archive)])
        try await publish([rows[0], rows[2]], to: workspace)
        XCTAssertEqual(workspace.open?.id, "c")
        workspace.move(["c"], .trash)
        try await publish([rows[0]], to: workspace)
        XCTAssertEqual(workspace.open?.id, "a")
        workspace.move(["a"], .trash)
        try await publish([], to: workspace)
        XCTAssertNil(workspace.open)
        XCTAssertEqual(workspace.targets, [])
    }

    func testAKeptThreadThatIsMovedMakesRoomForTheNext() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        try await publish([rows[0], rows[2]], to: workspace)
        workspace.move(["b"], .archive)
        XCTAssertEqual(workspace.rows.map(\.id), ["a", "c"])
        XCTAssertEqual(workspace.open?.id, "c")
        XCTAssertEqual(lists[0].actions, [.move(threadIds: ["b"], .archive)])
    }

    func testAThreadWhoseMoveWasRefusedIsKeptLikeAnyOtherLater() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        workspace.move(["b"], .archive)
        workspace.refused()
        try await publish([rows[0], rows[2]], to: workspace)
        XCTAssertEqual(workspace.open?.id, "b")
        XCTAssertEqual(workspace.rows.map(\.id), ["a", "b", "c"])
    }

    func testANewActionTakesTheNoticeOfTheLastRefusedOneAwaySoThatItsOwnRefusalIsNoticed() {
        let actions: [((MailWorkspace) -> Void, MailThreadsAction)] = [
            ({ $0.move(["a"], .trash) }, .move(threadIds: ["a"], .trash)),
            ({ $0.setRead(["a"], true) }, .setRead(threadIds: ["a"], true)),
            ({ $0.setFlagged(["a"], true) }, .setFlagged(threadIds: ["a"], true))
        ]
        for (act, action) in actions {
            let workspace = workspace(rows)
            let list = lists[lists.count - 1]
            act(workspace)
            XCTAssertEqual(list.actions, [action], "There is no notice to take away")
            list.publish(MailThreadsState(phase: .content, threads: rows, actionFailed: true))
            act(workspace)
            XCTAssertEqual(list.actions, [action, .dismissFailure, action])
        }
    }

    func testOnlyANewMessageOrDraftReadsTheOpenConversationAgain() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        try await publish([rows[0], .row("b", unread: false, flagged: true), rows[2]], to: workspace)
        XCTAssertEqual(conversations[0].model.actions, [])
        try await publish([rows[0], .row("b", count: 2), rows[2]], to: workspace)
        XCTAssertEqual(conversations[0].model.actions, [.refresh])
        XCTAssertEqual(conversations.count, 1)
    }

    func testAFilterThatHoldsTheOpenThreadSelectsItAndOneWithoutItClosesIt() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        try await publish([rows[1]], filter: .flagged, to: workspace)
        XCTAssertEqual(workspace.targets, ["b"])
        XCTAssertEqual(conversations.count, 1)
        try await publish([rows[0]], filter: .unread, to: workspace)
        XCTAssertEqual(workspace.rows.map(\.id), ["a"])
        XCTAssertNil(workspace.open)
        XCTAssertEqual(workspace.targets, [])
        workspace.click("a", modifiers: [])
        try await publish([], filter: .flagged, phase: .loading, to: workspace)
        XCTAssertEqual(workspace.open?.id, "a")
        try await publish([], filter: .flagged, to: workspace)
        XCTAssertNil(workspace.open)
    }

    func testAMessageThatComesWhileNobodyWatchesIsReadOnlyOnceSomebodyDoes() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        workspace.isWatched = false
        try await publish([rows[0], .row("b", unread: true, count: 2), rows[2]], to: workspace)
        XCTAssertEqual(conversations[0].model.actions, [.reload])
        workspace.isWatched = true
        workspace.isWatched = true
        XCTAssertEqual(conversations[0].model.actions, [.reload, .refresh])
    }

    func testTheOpenConversationIsReadAgainAfterTheListWithoutMarkingItRead() async throws {
        let workspace = workspace(rows)
        workspace.click("b", modifiers: [])
        try await publish(rows, refreshing: true, to: workspace)
        XCTAssertEqual(conversations[0].model.actions, [])
        try await publish(rows, to: workspace)
        XCTAssertEqual(conversations[0].model.actions, [.reload])
    }

    func testTheListOfDraftsHasNoThreadsToActOn() {
        let workspace = workspace(rows)
        workspace.show(.drafts)
        XCTAssertEqual(workspace.rows, [])
        workspace.cursor.selectAll(in: workspace.rows.map(\.id))
        XCTAssertEqual(workspace.targets, [])
    }

    // MARK: - Commands
    func testMarksAndFlagsGoToTheListForAllSelected() {
        let workspace = workspace(rows)
        workspace.cursor.selectAll(in: rows.map(\.id))
        workspace.setRead(workspace.targets, true)
        workspace.setFlagged(workspace.targets, true)
        XCTAssertEqual(lists[0].actions, [
            .setRead(threadIds: ["a", "b", "c"], true), .setFlagged(threadIds: ["a", "b", "c"], true)
        ])
    }
}

// MARK: - Rows
extension MailThreadItem {

    private static let times = ["a": "2026-12-21T12:00:00Z", "b": "2026-12-21T11:00:00Z", "c": "2026-12-21T10:00:00Z"]

    static func row(
        _ id: String,
        unread: Bool = false,
        flagged: Bool = false,
        count: Int = 1
    ) -> MailThreadItem {
        MailThreadItem(
            threadId: id, subject: "Subject \(id)", lastMessageAt: times[id] ?? "", senderName: "Petr",
            senderAddress: "petr@novak.cz", messageCount: count, unread: unread, flagged: flagged
        )
    }
}
