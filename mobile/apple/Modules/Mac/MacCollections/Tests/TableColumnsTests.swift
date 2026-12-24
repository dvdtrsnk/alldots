import CoreKit
@testable import MacCollections
import XCTest

final class TableColumnsTests: XCTestCase {

    // MARK: - Properties
    private let columns = [
        CollectionColumn(propertyKey: "agents", name: "Agents", kind: .longText),
        CollectionColumn(propertyKey: "date", name: "Date", kind: .date),
        CollectionColumn(propertyKey: "status", name: "Status", kind: .select),
        CollectionColumn(propertyKey: "completedAt", name: "Completed", kind: .date, isSystem: true)
    ]

    private func visible(_ preferences: TableColumnPreferences, _ databaseKey: String? = "projects") -> [String] {
        preferences.visible(of: columns, databaseKey: databaseKey).map(\.id)
    }

    // MARK: - Tests
    func testAKnownDatabaseStartsWithTheColumnsThatMatterAndAnyOtherWithItsOwnProperties() {
        XCTAssertEqual(visible(TableColumnPreferences()), ["status", "date"])
        XCTAssertEqual(visible(TableColumnPreferences(), nil), ["agents", "date", "status"])
    }

    func testAShownAndAHiddenColumnStaySo() {
        var preferences = TableColumnPreferences()
        preferences.shown = ["agents": true, "date": false]
        XCTAssertEqual(visible(preferences), ["status", "agents"])
    }

    func testAColumnMovesBeforeAnotherAndToTheEnd() {
        var preferences = TableColumnPreferences()
        let ordered = { preferences.ordered(self.columns, databaseKey: "projects") }
        preferences.move("date", before: "status", among: ordered())
        XCTAssertEqual(visible(preferences), ["date", "status"])
        preferences.move("date", before: nil, among: ordered())
        XCTAssertEqual(visible(preferences), ["status", "date"])
    }

    func testAColumnMovesOnePlaceAmongTheShownOnesAndStopsAtTheEnds() {
        var preferences = TableColumnPreferences()
        preferences.shown = ["agents": true]
        func move(_ key: String, by step: Int) -> [String] {
            let ordered = preferences.ordered(columns, databaseKey: "projects")
            preferences.move(key, by: step, shown: visible(preferences), among: ordered)
            return visible(preferences)
        }
        XCTAssertEqual(visible(preferences), ["status", "date", "agents"])
        XCTAssertEqual(move("status", by: 1), ["date", "status", "agents"])
        XCTAssertEqual(move("status", by: 1), ["date", "agents", "status"])
        XCTAssertEqual(move("status", by: 1), ["date", "agents", "status"])
        XCTAssertEqual(move("agents", by: -1), ["agents", "date", "status"])
        XCTAssertEqual(move("agents", by: -1), ["agents", "date", "status"])
        XCTAssertEqual(move("missing", by: 1), ["agents", "date", "status"])
    }

    func testAWidthStaysWithinItsLimitsAndIsKept() throws {
        var preferences = TableColumnPreferences()
        preferences.resize("date", to: 10)
        preferences.resize(TableColumnPreferences.title, to: 5_000)
        XCTAssertEqual(preferences.width(of: columns[1]), TableColumnPreferences.minimumWidth)
        XCTAssertEqual(preferences.titleWidth, TableColumnPreferences.maximumWidth)
        let kept = try JSONDecoder().decode(TableColumnPreferences.self, from: JSONEncoder().encode(preferences))
        XCTAssertEqual(kept, preferences)
    }
}
