import SharedSDK
import XCTest

@testable import CoreKit

private typealias SempFilePhase = CoreKit.SempFilePhase
private typealias SempFileProblem = CoreKit.SempFileProblem
private typealias SempDraftMention = CoreKit.SempDraftMention
private typealias SempUndoPhase = CoreKit.SempUndoPhase
private typealias SempReviewField = CoreKit.SempReviewField
private typealias SempThreadEffect = CoreKit.SempThreadEffect
private typealias SempPhase = CoreKit.SempPhase

/// Files, mentions, the review of changes and their actions reach Kotlin and back with their values.
@MainActor
final class SharedSempChatExtrasMappingTests: XCTestCase {

    private let mention = SempDraftMention(start: 4, length: 5, itemId: "i", databaseId: "d", title: "Plan")

    func testTheComposingActionsMapToTheirKotlinActions() {
        let send = SharedSempThreadScreenModel.action(.send("See @Plan", mentions: [mention]))
            as? SharedSDK.SempThreadActionSend
        XCTAssertEqual(send?.mentions.map { $0.itemId }, ["i"])
        XCTAssertEqual(send?.mentions.first?.start, 4)
        XCTAssertEqual(send?.mentions.first?.length, 5)
        let compose = SharedSempThreadScreenModel.action(.compose(text: "@Pl", caret: 3, mentions: []))
            as? SharedSDK.SempThreadActionCompose
        XCTAssertEqual(compose?.text, "@Pl")
        XCTAssertEqual(compose?.caret, 3)
        XCTAssertTrue(
            SharedSempThreadScreenModel.action(.closeMentions) is SharedSDK.SempThreadActionCloseMentions
        )
        let attach = SharedSempThreadScreenModel.action(
            .attachFile(name: "a.txt", mimeType: "text/plain", data: Data("hi".utf8))
        ) as? SharedSDK.SempThreadActionAttachFile
        XCTAssertEqual(attach?.name, "a.txt")
        XCTAssertEqual(attach?.mimeType, "text/plain")
        XCTAssertEqual(attach?.base64, "aGk=")
        XCTAssertEqual(
            (SharedSempThreadScreenModel.action(.retryFile(id: "f")) as? SharedSDK.SempThreadActionRetryFile)?.key,
            "f"
        )
        XCTAssertEqual(
            (SharedSempThreadScreenModel.action(.dismiss(.file(id: "f")))
                as? SharedSDK.SempThreadActionDismissFile)?.key,
            "f"
        )
    }

    func testRevertingAndReviewingMapBothWays() {
        XCTAssertEqual(
            (SharedSempThreadScreenModel.action(.revert(messageId: "m")) as? SharedSDK.SempThreadActionRevert)?
                .messageId,
            "m"
        )
        let open = SharedSempThreadScreenModel.action(
            .open(.review(messageId: "m", itemId: "i", databaseKey: "tasks", spaceId: "s"))
        ) as? SharedSDK.SempThreadActionOpenReview
        XCTAssertEqual(open?.messageId, "m")
        XCTAssertEqual(open?.itemId, "i")
        XCTAssertEqual(open?.databaseKey, "tasks")
        XCTAssertEqual(open?.spaceId, "s")
    }

    func testFilesMapEveryPhaseAndProblem() {
        func file(_ phase: SharedSDK.SempFilePhase, _ problem: SharedSDK.SempFileProblem?) -> SempFilePhase {
            CoreKit.SempFile(
                SharedSDK.SempFile(key: "k", name: "n", mimeType: "t", phase: phase, problem: problem)
            ).phase
        }
        XCTAssertEqual(file(.uploading, nil), .uploading)
        XCTAssertEqual(file(.ready, nil), .ready)
        XCTAssertEqual(file(.failed, .tooLarge), .failed(.tooLarge))
        XCTAssertEqual(file(.failed, .tooMany), .failed(.tooMany))
        XCTAssertEqual(file(.failed, .upload), .failed(.upload))
        XCTAssertEqual(file(.failed, nil), .failed(.upload))
    }

    func testMentionsAndUndoMap() {
        let state = CoreKit.SempMentionState(
            SharedSDK.SempMentionState(
                start: 2,
                query: "pl",
                loading: true,
                suggestions: [
                    SharedSDK.SempMentionSuggestion(
                        itemId: "i", databaseId: "d", databaseKey: "tasks", kind: .task, title: "Plan",
                        projectTitle: "Home"
                    )
                ],
                failed: true
            )
        )
        XCTAssertEqual(state.start, 2)
        XCTAssertEqual(state.query, "pl")
        XCTAssertTrue(state.isLoading)
        XCTAssertTrue(state.isFailed)
        XCTAssertEqual(state.suggestions.map(\.title), ["Plan"])
        XCTAssertEqual(state.suggestions.first?.projectTitle, "Home")
        XCTAssertEqual(
            CoreKit.SempEntryMention(
                SharedSDK.SempEntryMention(start: 1, length: 3, itemId: "i", databaseKey: nil)
            ),
            CoreKit.SempEntryMention(start: 1, length: 3, itemId: "i", databaseKey: nil)
        )
        let phases = [SharedSDK.SempUndoPhase.available, .undoing, .undone].map {
            CoreKit.SempUndo(SharedSDK.SempUndo(phase: $0, conflicts: 2))
        }
        XCTAssertEqual(phases.map(\.phase), [.available, .undoing, .undone])
        XCTAssertEqual(phases.map(\.conflicts), [2, 2, 2])
    }

    func testTheReviewStateAndActionsMap() {
        let state = SharedSempReviewScreenModel.state(
            SharedSDK.SempReviewState(
                phase: .ready,
                itemId: "i1",
                failure: nil,
                title: "Plan",
                databaseKey: "tasks",
                fields: [SharedSDK.SempReviewField(key: "status", label: "Status", before: "Open", after: nil)],
                canRevert: true,
                reverting: true,
                reverted: false,
                conflicts: 1,
                revertFailed: true
            )
        )
        XCTAssertEqual(state.phase, .ready)
        XCTAssertEqual(state.itemId, "i1")
        XCTAssertEqual(state.title, "Plan")
        XCTAssertEqual(state.fields, [SempReviewField(key: "status", label: "Status", before: "Open", after: nil)])
        XCTAssertTrue(state.canRevert)
        XCTAssertTrue(state.isReverting)
        XCTAssertFalse(state.isReverted)
        XCTAssertEqual(state.conflicts, 1)
        XCTAssertTrue(state.revertFailed)
        XCTAssertEqual(
            [SharedSDK.SempReviewPhase.hidden, .loading, .error].map { SempReviewPhase($0, failure: nil) },
            [.hidden, .loading, .failure(nil)]
        )
        XCTAssertTrue(SharedSempReviewScreenModel.action(.retry) is SharedSDK.SempReviewActionRetry)
        XCTAssertTrue(SharedSempReviewScreenModel.action(.revert) is SharedSDK.SempReviewActionRevert)
        XCTAssertTrue(SharedSempReviewScreenModel.action(.done) is SharedSDK.SempReviewActionDone)
        XCTAssertEqual(
            (SharedSempReviewScreenModel.action(.left(itemId: "i1")) as? SharedSDK.SempReviewActionLeft)?.itemId, "i1"
        )
    }
}
