import SharedSDK
import XCTest

@testable import CoreKit

/// Every branch of the mappings of the automatic tasks, the databases and the tool servers of a project's agent, over
/// Kotlin values built here.
@MainActor
final class SharedSempAgentManagementMappingTests: XCTestCase {

    // MARK: - Values
    func testEveryRuleRoundTrips() {
        let rules: [CoreKit.SempTaskRule] = [
            .dailyTime(time: "07:15"),
            .weekly(weekdays: [1, 7], time: "09:00"),
            .everyDays(days: 3, time: "18:30"),
            .interval(minutes: 45)
        ]
        for rule in rules { XCTAssertEqual(CoreKit.SempTaskRule(rule.shared), rule) }
    }

    func testEveryCaseOfTheEnumsMaps() {
        XCTAssertEqual(
            SharedSDK.SempTaskField.allCases.map(CoreKit.SempTaskField.init), CoreKit.SempTaskField.allCases
        )
        XCTAssertEqual(
            SharedSDK.SempTaskStart.allCases.map(CoreKit.SempTaskStart.init), CoreKit.SempTaskStart.allCases
        )
        XCTAssertEqual(
            SharedSDK.SempServerSync.allCases.map(CoreKit.SempServerSync.init),
            CoreKit.SempServerSync.allCases
        )
        XCTAssertEqual(
            SharedSDK.SempConnectFailure.allCases.map(CoreKit.SempConnectFailure.init),
            CoreKit.SempConnectFailure.allCases
        )
        for access in SharedSDK.SempDatabaseAccess.allCases {
            XCTAssertEqual(CoreKit.SempDatabaseAccess(access).shared, access)
        }
        XCTAssertEqual(SharedSDK.SempDatabaseAccess.allCases.count, CoreKit.SempDatabaseAccess.allCases.count)
    }

    // MARK: - State
    func testTheFormTheChoiceTheDatabasesAndTheConnectionReachTheState() {
        let form = SharedSDK.SempTaskForm(
            taskId: "t1",
            name: "Weekly",
            task: "Sum up",
            rule: SharedSDK.SempTaskRuleInterval(minutes: 60),
            ruleLabel: "Hourly",
            saving: true,
            refusal: .rule,
            failed: true
        )
        XCTAssertEqual(
            CoreKit.SempTaskForm(form),
            CoreKit.SempTaskForm(
                taskId: "t1", name: "Weekly", task: "Sum up", rule: .interval(minutes: 60), ruleLabel: "Hourly",
                saving: true, refusal: .rule, failed: true
            )
        )
        let choice = SharedSDK.SempServerChoice(
            phase: .ready,
            servers: [SharedSDK.SempServerOption(id: "m1", name: "Notes", url: "https://mcp.example.com")],
            connectingId: "m1",
            failure: .notCopyable
        )
        XCTAssertEqual(
            CoreKit.SempServerChoice(choice),
            CoreKit.SempServerChoice(
                phase: .ready,
                servers: [CoreKit.SempServerOption(id: "m1", name: "Notes", url: "https://mcp.example.com")],
                connectingId: "m1",
                failure: .notCopyable
            )
        )
        XCTAssertEqual(
            CoreKit.SempDatabaseRow(SharedSDK.SempDatabaseRow(id: "d1", name: "Tasks", access: .write)),
            CoreKit.SempDatabaseRow(id: "d1", name: "Tasks", access: .write)
        )
        XCTAssertEqual(
            CoreKit.SempServerConnection(SharedSDK.SempServerConnection(url: nil, sync: .never, busy: true)),
            CoreKit.SempServerConnection(url: nil, sync: .never, busy: true)
        )
    }

    func testTheStateKeepsWhatThePersonMayDoAndEveryPartOfThePage() {
        let kotlin = SharedSDK.SempProjectAgentState(
            phase: .ready,
            failure: nil,
            projectName: "Garden",
            sections: SharedSDK.SempSections(purpose: "p", allowed: "a", notAllowed: "n", general: "g"),
            saveState: .failed,
            finding: nil,
            inSpace: true,
            canEdit: true,
            canManage: false,
            servers: [
                SharedSDK.SempToolServer(
                    id: "m1",
                    name: "Notes",
                    online: true,
                    tools: [],
                    connection: SharedSDK.SempServerConnection(url: nil, sync: .ok, busy: false)
                )
            ],
            choice: SharedSDK.SempServerChoice(phase: .loading, servers: [], connectingId: nil, failure: nil),
            databases: [SharedSDK.SempDatabaseRow(id: "d1", name: "Tasks", access: .read)],
            form: SharedSDK.SempTaskForm(
                taskId: nil, name: "", task: "", rule: nil, ruleLabel: "", saving: false, refusal: nil, failed: false
            ),
            tasks: [task(enabled: true, onEvent: false), task(enabled: false, onEvent: false)],
            runs: [],
            partialFailure: true,
            changeFailed: false,
            hasUnsavedInstructions: true,
            refusedInstructions: [:],
            proposed: SharedSDK.SempProposedText(text: "# Plan", savedByName: "Eva"),
            answeringProposal: true
        )

        let state = SharedSempProjectAgentScreenModel.state(kotlin)

        XCTAssertEqual([state.inSpace, state.canEdit, state.canManage], [true, true, false])
        XCTAssertEqual([state.partialFailure, state.changeFailed], [true, false])
        XCTAssertEqual(state.saveState, .failed)
        XCTAssertFalse(state.canAnswerFinding)
        XCTAssertEqual(state.proposed, CoreKit.SempProposedText(text: "# Plan", savedByName: "Eva"))
        XCTAssertTrue(state.answeringProposal)
        XCTAssertEqual(state.servers.first?.connection, CoreKit.SempServerConnection(url: nil, sync: .ok))
        XCTAssertEqual(state.choice, CoreKit.SempServerChoice(phase: .loading))
        XCTAssertEqual(state.databases, [CoreKit.SempDatabaseRow(id: "d1", name: "Tasks", access: .read)])
        XCTAssertNotNil(state.form)
        XCTAssertNil(state.form?.taskId)
        XCTAssertEqual(state.tasks.map(\.canRun), [true, false])
        XCTAssertEqual(state.tasks.first?.rule, .interval(minutes: 30))
        XCTAssertEqual(state.tasks.first?.start, .alreadyRunning)
    }

    func testAFindingCanBeAnsweredWhileNoInstructionsWaitToBeSaved() {
        for (saveState, answerable) in [(SharedSDK.SempSaveState.idle, true), (.saving, false)] {
            let kotlin = SharedSDK.SempProjectAgentState(
                phase: .ready,
                failure: nil,
                projectName: nil,
                sections: SharedSDK.SempSections(purpose: "", allowed: "", notAllowed: "", general: ""),
                saveState: saveState,
                finding: SharedSDK.SempFinding(
                    id: "f", kind: .behavior, claim: "c", blocking: false, canAllow: true, canForbid: false
                ),
                inSpace: false,
                canEdit: true,
                canManage: true,
                servers: [],
                choice: nil,
                databases: [],
                form: nil,
                tasks: [],
                runs: [],
                partialFailure: false,
                changeFailed: false,
                hasUnsavedInstructions: false,
                refusedInstructions: [:],
                proposed: nil, answeringProposal: false
            )

            XCTAssertEqual(SharedSempProjectAgentScreenModel.state(kotlin).canAnswerFinding, answerable)
        }
    }

    private func task(enabled: Bool, onEvent: Bool) -> SharedSDK.SempTaskRow {
        SharedSDK.SempTaskRow(
            id: "t",
            name: "Weekly",
            ruleLabel: "Hourly",
            enabled: enabled,
            threadId: nil,
            lastAt: nil,
            lastFailed: false,
            lastWaiting: false,
            lastErrorSummary: nil,
            task: "Sum up",
            rule: SharedSDK.SempTaskRuleInterval(minutes: 30),
            onEvent: onEvent,
            start: .alreadyRunning
        )
    }

    func testARunOfASpaceKeepsItsResultAndHasNoCost() {
        let run = SharedSDK.SempRunView(
            id: "r1",
            title: "Weekly",
            display: .done,
            trigger: .tick,
            threadId: nil,
            projectName: nil,
            startedAt: "2026-12-01T08:00:00.000Z",
            durationMs: nil,
            approvalCount: 0,
            pendingApprovalCount: 0,
            errorSummary: nil,
            result: "Done",
            canRetry: false,
            totalCostUsd: nil,
            costIsEstimate: false,
            usage: []
        )

        XCTAssertEqual(CoreKit.SempRunView(run).result, "Done")
        XCTAssertNil(CoreKit.SempRunView(run).totalCostUsd)
    }

    // MARK: - Actions
    func testTheTaskActionsMapToTheirKotlinActions() {
        let run = SharedSempProjectAgentScreenModel.action(.task(.run(taskId: "t")))
        XCTAssertEqual((run as? SharedSDK.SempProjectAgentActionRunTask)?.taskId, "t")
        let open = SharedSempProjectAgentScreenModel.action(.task(.openForm(taskId: "t")))
        XCTAssertEqual((open as? SharedSDK.SempProjectAgentActionOpenTaskForm)?.taskId, "t")
        let new = SharedSempProjectAgentScreenModel.action(.task(.openForm(taskId: nil)))
        XCTAssertTrue(new is SharedSDK.SempProjectAgentActionOpenTaskForm)
        XCTAssertNil((new as? SharedSDK.SempProjectAgentActionOpenTaskForm)?.taskId)
        let close = SharedSempProjectAgentScreenModel.action(.task(.closeForm))
        XCTAssertTrue(close is SharedSDK.SempProjectAgentActionCloseTaskForm)
        let save = SharedSempProjectAgentScreenModel.action(
            .task(.saveForm(name: "n", task: "x", rule: .everyDays(days: 2, time: "08:00")))
        ) as? SharedSDK.SempProjectAgentActionSaveTaskForm
        XCTAssertEqual(save?.name, "n")
        XCTAssertEqual(save?.task, "x")
        XCTAssertEqual(save?.rule.map(CoreKit.SempTaskRule.init), .everyDays(days: 2, time: "08:00"))
    }

    func testTheActionsOfTheOwnerMapToTheirKotlinActions() {
        let access = SharedSempProjectAgentScreenModel.action(.setDatabase(databaseId: "d", access: .read))
            as? SharedSDK.SempProjectAgentActionSetDatabase
        XCTAssertEqual(access?.databaseId, "d")
        XCTAssertEqual(access?.access, .read)
        let sync = SharedSempProjectAgentScreenModel.action(.server(.sync(serverId: "m")))
        XCTAssertEqual((sync as? SharedSDK.SempProjectAgentActionSyncServer)?.serverId, "m")
        let disconnect = SharedSempProjectAgentScreenModel.action(.server(.disconnect(serverId: "m")))
        XCTAssertEqual((disconnect as? SharedSDK.SempProjectAgentActionDisconnectServer)?.serverId, "m")
        let choose = SharedSempProjectAgentScreenModel.action(.server(.choose))
        XCTAssertTrue(choose is SharedSDK.SempProjectAgentActionChooseServer)
        let close = SharedSempProjectAgentScreenModel.action(.server(.closeChoice))
        XCTAssertTrue(close is SharedSDK.SempProjectAgentActionCloseServerChoice)
        let connect = SharedSempProjectAgentScreenModel.action(.server(.connect(ownServerId: "o")))
        XCTAssertEqual((connect as? SharedSDK.SempProjectAgentActionConnectServer)?.ownServerId, "o")
    }
}
