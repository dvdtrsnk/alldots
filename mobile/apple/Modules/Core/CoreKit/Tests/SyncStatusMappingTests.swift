import SharedSDK
import XCTest

@testable import CoreKit

/// Every branch of the sync status bridge, with the Kotlin values it maps, and the real ViewModel behind it.
@MainActor
final class SyncStatusMappingTests: XCTestCase {

    private typealias Model = SharedSyncStatusScreenModel

    func testTheStateMapsTheOfflineStateAndTheCounts() {
        XCTAssertEqual(
            Model.state(SharedSDK.SyncStatusState(
                offline: true, waiting: 3, failed: 2, refused: [], known: true, lostOnSignOut: 4
            )),
            SyncStatusState(offline: true, waiting: 3, failed: 2, lostOnSignOut: 4)
        )
        XCTAssertEqual(
            Model.state(SharedSDK.SyncStatusState(
                offline: false, waiting: 0, failed: 0, refused: [], known: false, lostOnSignOut: 0
            )),
            SyncStatusState(offline: false, waiting: 0, failed: 0, isKnown: false)
        )
    }

    func testTheRefusedChangesMapWithEveryKind() {
        let kinds: [(SharedSDK.RefusedChangeKind, CoreKit.RefusedChangeKind)] = [
            (.created, .created), (.changed, .changed), (.deleted, .deleted), (.other, .other)
        ]
        for (kotlin, swift) in kinds {
            XCTAssertEqual(Model.kind(kotlin), swift)
        }
        let row = SharedSDK.RefusedChangeRow(
            id: "w1", title: "Call", kind: .changed, reason: .rejected, inboxItem: .cardInSpace, values: [],
            text: nil, canRetry: true
        )
        XCTAssertEqual(
            Model.state(SharedSDK.SyncStatusState(
                offline: false, waiting: 0, failed: 1, refused: [row], known: true, lostOnSignOut: 0
            )),
            SyncStatusState(
                offline: false,
                waiting: 0,
                failed: 1,
                refused: [
                    RefusedChange(id: "w1", title: "Call", kind: .changed, reason: .rejected, inboxItem: .cardInSpace)
                ]
            )
        )
        let untitled = SharedSDK.RefusedChangeRow(
            id: "w2", title: nil, kind: .other, reason: .notFound, inboxItem: nil, values: [],
            text: nil, canRetry: true
        )
        XCTAssertNil(Model.refused(untitled).title)
        XCTAssertNil(Model.refused(untitled).inboxItem)
    }

    func testTheValuesOfARefusedChangeMapWithAndWithoutWords() {
        let row = SharedSDK.RefusedChangeRow(
            id: "w1",
            title: "Call",
            kind: .changed,
            reason: .rejected,
            inboxItem: nil,
            values: [
                SharedSDK.RefusedValueRow(property: "Place", mine: "Office", theirs: ""),
                SharedSDK.RefusedValueRow(property: "Repeat", mine: nil, theirs: nil)
            ],
            text: nil,
            canRetry: true
        )
        XCTAssertEqual(
            Model.refused(row).values,
            [
                RefusedValue(property: "Place", mine: "Office", theirs: ""),
                RefusedValue(property: "Repeat", mine: nil, theirs: nil)
            ]
        )
    }

    func testTheTextOfARefusedChangeMapsWithWhetherItCanBeRetried() {
        for canRetry in [false, true] {
            let row = SharedSDK.RefusedChangeRow(
                id: "w1", title: "Call", kind: .changed, reason: .notFound, inboxItem: nil, values: [],
                text: "First line\nSecond line", canRetry: canRetry
            )
            XCTAssertEqual(Model.refused(row).text, "First line\nSecond line")
            XCTAssertEqual(Model.refused(row).canRetry, canRetry)
        }
    }

    func testEveryActionMapsToItsKotlinAction() throws {
        XCTAssertTrue(Model.action(.dismissFailures) is SharedSDK.SyncStatusActionDismissFailures)
        XCTAssertEqual(try XCTUnwrap(Model.action(.retry("w1")) as? SharedSDK.SyncStatusActionRetry).id, "w1")
        XCTAssertEqual(try XCTUnwrap(Model.action(.discard("w2")) as? SharedSDK.SyncStatusActionDiscard).id, "w2")
    }

    func testTheRealViewModelWithoutADeviceStoreIsOnlineAndClosesWithItsBridge() throws {
        var model: Model? = try XCTUnwrap(isolatedFactory().makeSyncStatus() as? Model)
        XCTAssertEqual(model?.state, SyncStatusState(offline: false, waiting: 0, failed: 0, isKnown: true))
        model?.send(.dismissFailures)
        let lease = try XCTUnwrap(model?.lease)
        XCTAssertFalse(lease.isClosed)
        model = nil
        XCTAssertTrue(lease.isClosed)
    }

    func testTheRealViewModelRelaysItsStateThroughTheStream() async throws {
        let model = try XCTUnwrap(isolatedFactory().makeSyncStatus() as? Model)
        let state = await firstState(of: model) { _ in true }
        XCTAssertEqual(state, SyncStatusState(offline: false, waiting: 0, failed: 0, isKnown: true))
    }
}

// MARK: - Helpers
// The helper waits with a timeout and then cancels its task, so a stream that ignores cancellation fails the test
// instead of hanging it.
private extension SyncStatusMappingTests {

    func firstState<Model: ScreenModel>(
        of model: Model,
        timeout: TimeInterval = 5,
        until predicate: @escaping @Sendable (Model.State) -> Bool
    ) async -> Model.State? {
        let found = Received<Model.State>()
        let matched = XCTestExpectation(description: "A matching state arrived")
        let observer = Task { @MainActor in
            for await state in model.states() where predicate(state) {
                found.values.append(state)
                matched.fulfill()
                return
            }
        }
        _ = await XCTWaiter.fulfillment(of: [matched], timeout: timeout)
        observer.cancel()
        return found.values.first
    }
}

/// Values a test task received on the main actor.
@MainActor
private final class Received<Value> {

    // MARK: - Properties
    var values: [Value] = []
}
