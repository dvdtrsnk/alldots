import CoreKit
@testable import MacCollections
import XCTest

final class ColumnStorageTests: XCTestCase {

    // MARK: - Properties
    private let suite = "ColumnStorageTests"
    private var defaults = UserDefaults.standard
    private var storage: ColumnStorage { ColumnStorage(defaults: defaults) }

    // MARK: - Setup
    override func setUpWithError() throws {
        defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
    }

    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    // MARK: - Tests
    func testEveryLayoutIsKeptForItsDatabase() {
        for layout in [CollectionLayout.list, .gallery, .board] {
            storage.save(layout, for: "books")
            XCTAssertEqual(storage.layout(for: "books"), layout)
        }
        XCTAssertNil(storage.layout(for: "movies"))
    }

    func testTheColumnsAreKeptForTheirDatabase() {
        let columns = TableColumnPreferences(widths: ["name": 200], order: ["b", "a"], shown: ["c": false])
        storage.save(columns, for: "books")
        XCTAssertEqual(storage.load(for: "books"), columns)
        XCTAssertEqual(storage.load(for: "movies"), TableColumnPreferences())
    }

    func testWhatCannotBeReadIsTheDefault() {
        defaults.set(Data("no columns".utf8), forKey: "collections.columns.books")
        defaults.set("carousel", forKey: "collections.layout.books")
        XCTAssertEqual(storage.load(for: "books"), TableColumnPreferences())
        XCTAssertNil(storage.layout(for: "books"))
    }

    func testNothingIsKeptWithoutADatabase() {
        storage.save(CollectionLayout.board, for: nil)
        storage.save(TableColumnPreferences(order: ["a"]), for: nil)
        XCTAssertEqual(defaults.persistentDomain(forName: suite)?.count ?? 0, 0)
    }
}
