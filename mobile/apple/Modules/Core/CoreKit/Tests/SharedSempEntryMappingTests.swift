import SharedSDK
import XCTest

@testable import CoreKit

/// What a line of a conversation and the message being written carry over from the Kotlin state, every field set.
@MainActor
final class SharedSempEntryMappingTests: XCTestCase {

    func testAnEntryCarriesItsChipsCardsMentionsAndUndo() {
        let phases: [(SharedSDK.SempUndoPhase, CoreKit.SempUndoPhase)] = [
            (.available, .available), (.undoing, .undoing), (.undone, .undone)
        ]
        for (kotlin, swift) in phases {
            let entry = CoreKit.SempEntry(SharedSDK.SempEntry(
                id: "m1",
                role: .assistant,
                text: "Done",
                systemKey: nil,
                chips: [
                    SharedSDK.SempChip(kind: .task, label: "Call", exists: true, itemId: "i1", databaseKey: "tasks")
                ],
                delivery: nil,
                deliveryFailure: nil,
                replyPhase: .done,
                run: nil,
                changes: [
                    card("i2", reviewable: true, reverted: false),
                    card("i3", reviewable: false, reverted: true)
                ],
                approvals: [],
                failure: nil,
                incomplete: false,
                canRegenerate: true,
                handoff: nil,
                createdAt: "2026-01-02T03:04:05Z",
                notTaken: false,
                mentions: [SharedSDK.SempEntryMention(start: 1, length: 3, itemId: "i4", databaseKey: "pages")],
                undo: SharedSDK.SempUndo(phase: kotlin, conflicts: 2)
            ))

            XCTAssertEqual(entry, CoreKit.SempEntry(
                id: "m1",
                role: .assistant,
                text: "Done",
                chips: [CoreKit.SempChip(kind: .task, label: "Call", itemId: "i1", databaseKey: "tasks")],
                changes: [
                    expectedCard("i2", reviewable: true, reverted: false),
                    expectedCard("i3", reviewable: false, reverted: true)
                ],
                canRegenerate: true,
                createdAt: "2026-01-02T03:04:05Z",
                mentions: [CoreKit.SempEntryMention(start: 1, length: 3, itemId: "i4", databaseKey: "pages")],
                undo: CoreKit.SempUndo(phase: swift, conflicts: 2)
            ))
        }
    }

    func testAChatCarriesItsFilesAndTheOpenListOfMentions() {
        let state = SharedSempThreadScreenModel.state(chatWithAFileAndMentions())

        XCTAssertEqual(state, CoreKit.SempThreadState(
            phase: .ready,
            threadId: "t1",
            files: [CoreKit.SempFile(id: "k", name: "notes.txt", mimeType: "text/plain", phase: .ready)],
            mention: CoreKit.SempMentionState(
                start: 2,
                query: "pl",
                isLoading: true,
                suggestions: [
                    CoreKit.SempMentionSuggestion(
                        itemId: "i", databaseId: "d", databaseKey: "tasks", kind: .task, title: "Plan",
                        projectTitle: "Home"
                    )
                ],
                isFailed: true
            ),
            hasSendables: true
        ))
    }

    private func chatWithAFileAndMentions() -> SharedSDK.SempThreadState {
        SharedSDK.SempThreadState(
            phase: .ready,
            failure: nil,
            type: .chat,
            threadId: "t1",
            title: nil,
            subject: nil,
            tick: nil,
            entries: [],
            hasOlder: false,
            loadingOlder: false,
            attachments: [],
            canAttach: true,
            sending: false,
            notice: nil,
            actionFailed: false,
            actionFailure: nil,
            asking: false,
            files: [
                SharedSDK.SempFile(key: "k", name: "notes.txt", mimeType: "text/plain", phase: .ready, problem: nil)
            ],
            mention: SharedSDK.SempMentionState(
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
            ),
            hasSendables: true,
            sendBlocked: false
        )
    }

    private func card(_ itemId: String, reviewable: Bool, reverted: Bool) -> SharedSDK.SempChangeCard {
        SharedSDK.SempChangeCard(
            itemId: itemId, databaseId: "d1", databaseKey: "tasks", kind: .task, change: .updated, label: "Plan",
            active: true, spaceId: "s1", reviewable: reviewable, reverted: reverted
        )
    }

    private func expectedCard(_ itemId: String, reviewable: Bool, reverted: Bool) -> CoreKit.SempChangeCard {
        CoreKit.SempChangeCard(
            itemId: itemId, databaseId: "d1", databaseKey: "tasks", kind: .task, change: .updated, label: "Plan",
            active: true, spaceId: "s1", reviewable: reviewable, reverted: reverted
        )
    }
}
