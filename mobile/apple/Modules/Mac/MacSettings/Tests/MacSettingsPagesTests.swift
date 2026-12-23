import CoreKit
import MacKit
@testable import MacSettings
import XCTest

@MainActor
final class MacSettingsPagesTests: XCTestCase {

    func testTheAreaShowsTheTrashInATabAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacSettingsPages.view(for: .trash, models: models))
        XCTAssertNil(MacSettingsPages.view(for: .habits, models: models))
    }
}
