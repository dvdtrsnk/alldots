import CoreKit
@testable import MacCollections
import XCTest

final class CollectionKeptTests: XCTestCase {

    func testASelectionWithALockedRowOrAHealthRecordIsNotDeleted() {
        let record = SharedRecord(userId: "u", displayName: "Eva", mine: false, canRemove: true)
        var state = CollectionState(phase: .content)
        state.table = CollectionTable(
            titleKey: "name", titleName: "Name", columns: [], cells: [:],
            locks: ["locked": .guestsInvited], sharedRecords: ["record": record]
        )
        let cases: [(ids: [String], kept: Bool)] = [
            (["free"], false),
            (["free", "other"], false),
            (["locked"], true),
            (["free", "locked"], true),
            (["free", "record"], true)
        ]
        for (ids, kept) in cases {
            XCTAssertEqual(state.keptFromDeletion(ids), kept, "\(ids)")
        }
    }
}
