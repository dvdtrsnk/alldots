import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class MacCollectionsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCollectionsPages.view(for: .allProjects, models: models))
        XCTAssertNil(MacCollectionsPages.view(for: .habits, models: models))
    }
}
