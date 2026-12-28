import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemTenantTests: XCTestCase {

    func testAProjectSaysItsOwnTenantAndAnythingElseLivesWithWhatHoldsIt() {
        let cases: [(named: String?, key: String?, page: String?, expected: String?)] = [
            (nil, "projects", nil, nil),
            (nil, "projects", "s", nil),
            ("s", "projects", nil, "s"),
            ("t", "projects", "s", "t"),
            (nil, "people", nil, nil),
            (nil, "people", "s", "s"),
            (nil, "files", "s", "s"),
            (nil, nil, "s", "s"),
            ("t", "files", "s", "t")
        ]
        for (named, key, page, expected) in cases {
            XCTAssertEqual(
                itemTenant(named, databaseKey: key, in: page), expected,
                "\(named ?? "-") \(key ?? "-") on \(page ?? "-")"
            )
        }
    }

    func testWhatARowGivesToSempNamesItsTenant() {
        let target = SempTarget.item(id: "a", title: "Ada", databaseKey: "people", spaceId: "s")
        XCTAssertEqual(target.spaceId, "s")
    }

    /// A person held by a shared event of the merged list names no tenant and lives in the event's.
    func testTheTargetOfARelationOpensInItsTenant() {
        let person = FieldTarget(id: "h", databaseKey: "people", title: "Jana", color: nil)
        let parent = FieldTarget(id: "p", databaseKey: "projects", title: "Home", color: nil)
        let shared = FieldTarget(id: "c", databaseKey: "projects", title: "Cottage", color: nil, spaceId: "s")
        let cases: [(FieldTarget, String?, MacDestination)] = [
            (person, "s", .item(id: "h", databaseKey: "people", spaceId: "s")),
            (person, nil, .item(id: "h", databaseKey: "people")),
            (parent, "s", .item(id: "p", databaseKey: "projects")),
            (shared, nil, .item(id: "c", databaseKey: "projects", spaceId: "s"))
        ]
        for (target, page, expected) in cases {
            XCTAssertEqual(target.destination(in: page, of: "people"), expected)
        }
    }
}
