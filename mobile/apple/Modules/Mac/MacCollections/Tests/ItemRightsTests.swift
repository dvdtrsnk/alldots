import CoreKit
@testable import MacCollections
import XCTest

final class ItemRightsTests: XCTestCase {

    func testARowIsRenamedOnlyWithoutALockAndByWhoCanWrite() {
        let cases: [(readOnly: Bool, lock: EventLock?, renamed: Bool)] = [
            (false, nil, true), (false, .organizedByOthers, false), (true, nil, false), (true, .guestsInvited, false)
        ]
        for (readOnly, lock, renamed) in cases {
            let row = CollectionRow(
                id: "a", title: "a", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
                readOnly: readOnly
            )
            XCTAssertEqual(row.mayRename(lock: lock), renamed, "readOnly \(readOnly), \(String(describing: lock))")
        }
    }

    func testWhoCanOnlyReadKeepsThePinTheAreasAndTheParentOfTheRoot() {
        let keys = ["title", "status", "rating", "parent", "tags", "pinned", "notes"]
        let cases: [(readOnly: Bool, isShared: Bool, allowed: [String])] = [
            (false, false, keys),
            (false, true, keys),
            (true, true, ["parent", "tags", "pinned"]),
            (true, false, ["tags", "pinned"])
        ]
        for (readOnly, isShared, allowed) in cases {
            let row = CollectionRow(
                id: "a", title: "a", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
                isShared: isShared, readOnly: readOnly
            )
            XCTAssertEqual(keys.filter(row.mayEdit), allowed, "readOnly \(readOnly), shared \(isShared)")
        }
    }
}
