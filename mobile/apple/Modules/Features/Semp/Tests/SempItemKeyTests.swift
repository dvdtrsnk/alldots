import CoreKit
import XCTest

@testable import SempFeature

/// The database of an item a conversation shows, by which a tapped link of it opens.
@MainActor
final class SempItemKeyTests: XCTestCase {

    func testTheKeyOfAnItemComesFromAChangeAMentionOrAChip() {
        let state = SempThreadState(phase: .ready, entries: [
            SempEntry(id: "a", role: .assistant, text: nil, changes: [
                SempChangeCard(
                    itemId: "changed", databaseId: "d", databaseKey: "tasks", kind: .task, change: .updated,
                    label: nil, active: true
                )
            ]),
            SempEntry(id: "b", role: .user, text: "@Plan", mentions: [
                SempEntryMention(start: 0, length: 5, itemId: "mentioned", databaseKey: "events")
            ]),
            SempEntry(id: "c", role: .user, text: nil, chips: [
                SempChip(kind: .task, label: nil, itemId: "chipped", databaseKey: "pages")
            ])
        ])
        let cases: [(String, String?)] = [
            ("changed", "tasks"), ("mentioned", "events"), ("chipped", "pages"), ("unknown", nil)
        ]
        for (itemId, key) in cases {
            XCTAssertEqual(state.databaseKey(of: itemId), key, itemId)
        }
    }
}
