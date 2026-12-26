import CoreKit
import XCTest

@testable import CollectionsFeature

/// The small rules of a project's page: what leaving a title field does, and what a group of personal links is called.
final class ProjectPageRulesTests: XCTestCase {

    // MARK: - Title
    func testLeavingATitleFieldSendsAChangeAndRestoresABlankOne() {
        let cases: [(draft: String, expected: LeftTitle)] = [
            ("Cottage", .keep), ("Cabin", .rename), ("", .restore), ("  \n", .restore)
        ]
        for (draft, expected) in cases {
            XCTAssertEqual(LeftTitle(draft: draft, saved: "Cottage"), expected, "\"\(draft)\"")
        }
    }

    // MARK: - Personal links
    func testAGroupTakesTheNameOfTheRelatedCollectionThenOfItsDatabaseThenAWord() {
        let related = [
            RelatedView(databaseId: "d1", databaseKey: "journal", name: "My diary", icon: nil, color: nil, count: 1)
        ]
        let cases: [(key: String?, database: String?, expected: PersonalLinkGroup.Heading)] = [
            ("journal", "Journal", .name("My diary")),
            ("books", "Library", .name("Library")),
            ("books", nil, .word(key: "project.links.books")),
            ("things", nil, .word(key: "project.links.other")),
            (nil, nil, .word(key: "project.links.other"))
        ]
        for row in cases {
            let group = PersonalLinkGroup(
                databaseId: "g", databaseKey: row.key, databaseName: row.database, count: 0, items: []
            )
            XCTAssertEqual(group.heading(among: related), row.expected, "\(row.key ?? "no key")")
        }
    }
}
