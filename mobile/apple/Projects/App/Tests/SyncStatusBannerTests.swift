import CoreKit
import SwiftUI
import XCTest

@testable import Alldots

/// The banner above the tabs of a signed-in scene: what it shows for each state of the changes not on the server
/// yet, that it follows its model while shown, and that its dismissal reaches the model.
final class SyncStatusBannerTests: XCTestCase {

    // MARK: - Tests
    func testOnlineWithNoRefusedChangeTheBannerShowsNothing() {
        XCTAssertEqual(SyncStatusLine.lines(for: SyncStatusState(offline: false, waiting: 0, failed: 0)), [])
        XCTAssertEqual(
            SyncStatusLine.lines(for: SyncStatusState(offline: false, waiting: 2, failed: 0)),
            [],
            "Changes that wait while the scene is online are being sent, so nothing is shown"
        )
    }

    func testOfflineTheBannerShowsHowManyChangesWait() {
        XCTAssertEqual(
            SyncStatusLine.lines(for: SyncStatusState(offline: true, waiting: 0, failed: 0)),
            [.offline(waiting: 0)]
        )
        XCTAssertEqual(
            SyncStatusLine.lines(for: SyncStatusState(offline: true, waiting: 3, failed: 0)),
            [.offline(waiting: 3)]
        )
    }

    func testRefusedChangesShowBelowTheOfflineLineUntilDismissed() {
        XCTAssertEqual(
            SyncStatusLine.lines(for: SyncStatusState(offline: false, waiting: 0, failed: 2)),
            [.failed(count: 2)]
        )
        XCTAssertEqual(
            SyncStatusLine.lines(for: SyncStatusState(offline: true, waiting: 1, failed: 2)),
            [.offline(waiting: 1), .failed(count: 2)]
        )
    }

    @MainActor
    func testTheShownBannerFollowsItsModelAndForwardsTheDismissal() async throws {
        let model = ScriptedSyncStatusScreenModel(state: SyncStatusState(offline: true, waiting: 3, failed: 0))
        let viewModel = SyncStatusViewModel(model: model)
        let window = try SceneWindow(closedAfter: self)
        try await window.show(SyncStatusBanner(viewModel: viewModel))
        XCTAssertEqual(viewModel.state, SyncStatusState(offline: true, waiting: 3, failed: 0))

        model.publish(SyncStatusState(offline: false, waiting: 0, failed: 2))
        try await eventually { viewModel.state.failed == 2 }
        XCTAssertEqual(SyncStatusLine.lines(for: viewModel.state), [.failed(count: 2)])

        viewModel.dismissFailures()
        XCTAssertEqual(model.actions, [.dismissFailures])
        window.close()
    }

    @MainActor
    func testTheRefusedChangesForwardEachRetryAndDiscard() {
        let model = ScriptedSyncStatusScreenModel(state: SyncStatusState(
            offline: false,
            waiting: 0,
            failed: 2,
            refused: [
                RefusedChange(id: "w1", title: "Call the bank", kind: .changed, reason: .rejected),
                RefusedChange(id: "w2", title: nil, kind: .deleted, reason: .notFound)
            ]
        ))
        let viewModel = SyncStatusViewModel(model: model)

        viewModel.retry("w1")
        viewModel.discard("w2")

        XCTAssertEqual(model.actions, [.retry("w1"), .discard("w2")])
    }

    @MainActor
    func testAValueOfARefusedChangeSaysBothItsTextsOrNone() throws {
        let words = try XCTUnwrap(
            RefusedChangesSheet.words(of: RefusedValue(property: "Place", mine: "Office", theirs: ""))
        )
        XCTAssertTrue(words.mine.contains("Office"), words.mine)
        XCTAssertTrue(words.theirs.contains(String(localized: "sync.refused.nothing")), words.theirs)
        XCTAssertFalse([words.mine, words.theirs].contains { $0.contains("sync.") }, "The texts are in the catalog")
        XCTAssertNil(RefusedChangesSheet.words(of: RefusedValue(property: "Repeat", mine: nil, theirs: nil)))
    }

    @MainActor
    func testAListedTextReachesTheListWholeInBothLanguages() throws {
        let text = String(repeating: "A long sentence of a note.\n", count: 40)
        let model = ScriptedSyncStatusScreenModel(state: SyncStatusState(
            offline: false,
            waiting: 0,
            failed: 2,
            refused: [
                RefusedChange(id: "lost", title: nil, kind: .changed, reason: .notFound, text: text, canRetry: false),
                RefusedChange(id: "viewer", title: nil, kind: .changed, reason: .rejected, text: text)
            ]
        ))
        let viewModel = SyncStatusViewModel(model: model)

        XCTAssertEqual(viewModel.state.refused.map(\.text), [text, text])
        XCTAssertEqual(viewModel.state.refused.map(\.canRetry), [false, true])
        for (language, prefix) in [("en", "Your change: "), ("cs", "Tvoje změna: ")] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            XCTAssertEqual(RefusedChangesSheet.written(text, bundle: bundle), prefix + text)
        }
    }

    @MainActor
    func testARefusedEditOfACapturedItemSaysWhatItsCardDoes() {
        let reason = { (item: InboxItemRefusal?) in
            RefusedChangesSheet.reason(
                of: RefusedChange(id: "w1", title: "Call", kind: .changed, reason: .rejected, inboxItem: item)
            )
        }
        XCTAssertEqual(reason(nil), String(localized: "sync.reason.rejected"))
        XCTAssertEqual(reason(.cardInSpace), String(localized: "sync.reason.inboxCardInSpace"))
        XCTAssertEqual(reason(.cardEnteringSpace), String(localized: "sync.reason.inboxCardEnteringSpace"))
        XCTAssertEqual(Set([reason(nil), reason(.cardInSpace), reason(.cardEnteringSpace)]).count, 3)
        XCTAssertFalse(reason(.cardInSpace).hasPrefix("sync."), "The text is in the catalog")
    }
}
