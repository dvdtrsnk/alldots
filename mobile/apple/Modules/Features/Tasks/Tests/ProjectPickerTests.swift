import CoreKit
import XCTest

@testable import TasksFeature

/// The project picker of a task or an event: the words of its page. What the search finds is the shared layer's
/// (`ItemDetailsViewModelTest`), so the page is only checked to be translated.
final class ProjectPickerTests: XCTestCase {

    // MARK: - Path
    func testTwoProjectsOfOneNameAreToldApartByTheirPaths() {
        let painting = ProjectRef(id: "b", title: "Painting", parentId: "a", ancestors: ["Renovation"])
        let otherPainting = ProjectRef(id: "d", title: "Painting")
        XCTAssertEqual(ProjectPath.text(painting.path), "Renovation > Painting")
        XCTAssertEqual(ProjectPath.text(otherPainting.path), "Painting")
    }

    // MARK: - Catalog
    func testTheWordsOfThePickerAreTranslatedToEnglishAndCzech() throws {
        let keys = [
            "details.project.search", "details.project.noMatch", "tasks.row.fromSubproject", "tasks.filter.onlyThis"
        ]
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertNotEqual(english, czech, key)
        }
    }

    private func text(_ key: String, language: String) throws -> String {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return bundle.localizedString(forKey: key, value: "<missing>", table: nil)
    }
}
