import CoreKit
@testable import MacCollections
import XCTest

@MainActor
final class PersonalLinksTests: XCTestCase {

    func testGroupsOfOneNameAreOneButtonNamedAfterWhatTheyHold() {
        let kinds = PersonalLinksSection.kinds(of: [
            group("j", "journal", "Journal", ["d"]),
            group("h", "healthRecords", nil, ["h"]),
            group("a", nil, "Wines", ["w1"]),
            group("b", nil, "Wines", ["w2"]),
            group("c", nil, nil, ["o"])
        ])
        XCTAssertEqual(kinds.map(\.id), ["journal", "healthRecords", "a", "c"])
        XCTAssertEqual(kinds.map(\.count), [1, 1, 2, 1])
        XCTAssertEqual(kinds[2].name, "Wines")
        XCTAssertNotEqual(kinds[0].name, "Journal")
        XCTAssertFalse(kinds[1].name.isEmpty)
        XCTAssertFalse(kinds[3].name.isEmpty)
    }

    func testOneItemOpensAtOnceAndSeveralAreListedWithTheRestCounted() {
        let many = (1...50).map { "i\($0)" }
        let kinds = PersonalLinksSection.kinds(of: [
            group("j", "journal", nil, ["d"]),
            group("a", nil, "Wines", ["w1", "w2"]),
            group("b", "books", "Books", many, count: 60)
        ])
        XCTAssertEqual(kinds.map { $0.single?.id }, ["d", nil, nil])
        XCTAssertEqual(kinds.map(\.more), [0, 0, 10])
        XCTAssertEqual(kinds[0].single?.databaseKey, "journal")
    }

    func testNothingIsShownWithoutLinks() {
        XCTAssertEqual(PersonalLinksSection.kinds(of: []), [])
    }

    private func group(
        _ databaseId: String, _ key: String?, _ name: String?, _ ids: [String], count: Int? = nil
    ) -> PersonalLinkGroup {
        PersonalLinkGroup(
            databaseId: databaseId, databaseKey: key, databaseName: name, count: count ?? ids.count,
            items: ids.map { PersonalLinkItem(id: $0, title: $0) }
        )
    }
}
