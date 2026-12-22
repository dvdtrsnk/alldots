import CoreKit
@testable import MacInbox
import MacKit
import XCTest

@MainActor
final class MacInboxPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacInboxPages.view(for: .inbox, models: models))
        XCTAssertNil(MacInboxPages.view(for: .habits, models: models))
        XCTAssertNotNil(MacInboxPages.quickCreate(.capture, models: models))
        XCTAssertNil(MacInboxPages.quickCreate(.task(), models: models))
    }
}
