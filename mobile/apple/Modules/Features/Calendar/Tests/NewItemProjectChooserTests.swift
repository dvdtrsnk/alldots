import CoreKit
import XCTest

@testable import CalendarFeature

/// What the project chooser of the new item form lists for a search.
final class NewItemProjectChooserTests: XCTestCase {

    private let projects = [
        ProjectRef(id: "a", title: "Chata"),
        ProjectRef(id: "b", title: "Střecha", ancestors: ["Chata"]),
        ProjectRef(id: "c", title: "Domov")
    ]

    func testTheSearchFindsAProjectByItsOwnNameAndByOneAboveIt() {
        let cases: [(search: String, ids: [String])] = [
            ("", ["a", "b", "c"]), ("chata", ["a", "b"]), ("střecha", ["b"]), ("zzz", [])
        ]
        for item in cases {
            XCTAssertEqual(
                NewItemProjectChooser.matching(projects, search: item.search).map(\.id), item.ids, item.search
            )
        }
    }
}
