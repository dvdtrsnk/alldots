import SharedSDK
import XCTest

@testable import CoreKit

private typealias SempHandoffCard = CoreKit.SempHandoffCard

/// What the Semp bridges and the notification target carry of a shared space: the spaces an approvals list leaves out,
/// the space of a run, how a hand-off ended and the request a notification names.
@MainActor
final class SharedSempSpaceMappingTests: XCTestCase {

    // MARK: - Tests
    func testTheApprovalsNameTheSpacesLeftOutAndARunNamesItsSpace() {
        let state = SharedSempApprovalsScreenModel.state(
            SharedSDK.SempApprovalsState(
                phase: .ready,
                failure: nil,
                tab: .pending,
                items: [],
                pendingCount: 2,
                hasMore: false,
                loadingMore: false,
                expanded: ["a1"],
                unavailableSpaces: ["Team"]
            )
        )
        XCTAssertEqual(
            state,
            CoreKit.SempApprovalsState(
                phase: .ready,
                pendingCount: 2,
                expanded: ["a1"],
                unavailableSpaces: ["Team"]
            )
        )
        for space in ["s1", nil] {
            let effect = SharedSDK.SempApprovalsEffectOpenRun(runId: "r1", spaceId: space)
            XCTAssertEqual(SharedSempApprovalsScreenModel.effect(effect), .openRun(runId: "r1", spaceId: space))
            XCTAssertEqual(
                SharedSempThreadScreenModel.effect(
                    SharedSDK.SempThreadEffectOpenRun(runId: "r1", messageId: nil, spaceId: space)
                ),
                .openRun(runId: "r1", messageId: nil, spaceId: space)
            )
        }
    }

    func testWhatOpensAnObjectAndTheObjectGivenToTheChatNameTheirSpace() {
        XCTAssertEqual(
            SharedSempStatusScreenModel.effect(
                SharedSDK.SempStatusEffectOpenProject(projectId: "p1", spaceId: "s1")
            ),
            .openProject(projectId: "p1", spaceId: "s1")
        )
        XCTAssertEqual(
            SharedSempThreadScreenModel.effect(
                SharedSDK.SempThreadEffectOpenItem(itemId: "i1", databaseKey: "tasks", spaceId: "s1")
            ),
            .openItem(itemId: "i1", databaseKey: "tasks", spaceId: "s1")
        )
        XCTAssertEqual(
            SharedSempThreadScreenModel.effect(
                SharedSDK.SempThreadEffectShowChanges(itemId: "i1", databaseKey: "tasks", spaceId: "s1", above: [])
            ),
            .showChanges(itemId: "i1", databaseKey: "tasks", spaceId: "s1")
        )
        let card = SharedSDK.SempChangeCard(
            itemId: "i1", databaseId: "d1", databaseKey: nil, kind: .task, change: .created, label: nil,
            active: true, spaceId: "s1", reviewable: false, reverted: false
        )
        XCTAssertEqual(CoreKit.SempChangeCard(card).spaceId, "s1")
        let target = CoreKit.SempTarget(kind: .task, title: "Call", itemId: "i1", spaceId: "s1")
        XCTAssertEqual(target.shared.spaceId, "s1")
    }

    func testAHandoffMapsHowItEndedAndWhetherItsRunOpens() {
        let done = SharedSDK.SempHandoffCard(
            state: .done,
            spaceId: "s1",
            spaceName: "Family",
            projectName: "Holiday",
            runId: "r1",
            result: "Booked",
            errorCode: nil,
            canOpenRun: true
        )
        XCTAssertEqual(
            SempHandoffCard(done),
            SempHandoffCard(
                state: .done,
                spaceId: "s1",
                spaceName: "Family",
                projectName: "Holiday",
                runId: "r1",
                result: "Booked"
            )
        )
        let failed = SharedSDK.SempHandoffCard(
            state: .failed,
            spaceId: "s1",
            spaceName: nil,
            projectName: nil,
            runId: "r2",
            result: nil,
            errorCode: "internal",
            canOpenRun: false
        )
        XCTAssertEqual(
            SempHandoffCard(failed),
            SempHandoffCard(
                state: .failed,
                spaceId: "s1",
                spaceName: nil,
                projectName: nil,
                runId: "r2",
                errorCode: "internal",
                canOpenRun: false
            )
        )
    }

    func testAMessageThatEndsAHandoffCarriesItsCard() {
        let entry = CoreKit.SempEntry(
            SharedSDK.SempEntry(
                id: "m1",
                role: .system,
                text: nil,
                systemKey: "handoff.outcome.error",
                chips: [],
                delivery: nil,
                deliveryFailure: nil,
                replyPhase: .done,
                run: nil,
                changes: [],
                approvals: [],
                failure: nil,
                incomplete: false,
                canRegenerate: false,
                handoff: SharedSDK.SempHandoffCard(
                    state: .failed,
                    spaceId: "s1",
                    spaceName: "Family",
                    projectName: nil,
                    runId: "r1",
                    result: nil,
                    errorCode: "cancelled",
                    canOpenRun: true
                ),
                createdAt: nil,
                notTaken: false,
                mentions: [],
                undo: nil
            )
        )
        XCTAssertEqual(
            entry.handoff,
            SempHandoffCard(
                state: .failed,
                spaceId: "s1",
                spaceName: "Family",
                projectName: nil,
                runId: "r1",
                errorCode: "cancelled"
            )
        )
    }

    func testARequestOfANotificationKeepsItsSpace() {
        for space in ["s1", nil] {
            let approval = SharedSDK.NotificationTargetApproval(approvalId: "a1", spaceId: space)
            XCTAssertEqual(SharedDeviceNotifications.target(approval), .approval(id: "a1", spaceId: space))
        }
        let notifications = SharedDeviceNotifications(sessionStore: .memory)
        XCTAssertEqual(
            notifications.target(of: ["link_href": "?page=inbox&approvalRequestId=a1", "space_id": "s1"]),
            .approval(id: "a1", spaceId: "s1")
        )
    }
}
