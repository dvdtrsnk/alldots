import CoreKit
import MacKit
@testable import MacMail
import XCTest

@MainActor
final class MacMailPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacMailPages.view(for: .mail(), models: models))
        for page in [MacDestination.mailThread(id: "t"), .mailCompose(.new), .projectMailSignals(projectId: "p")] {
            XCTAssertNotNil(MacMailPages.view(for: page, models: models))
        }
        XCTAssertNil(MacMailPages.view(for: .habits, models: models))
        XCTAssertNotNil(MacMailPages.quickCreate(.mail(.new), models: models))
        XCTAssertNil(MacMailPages.quickCreate(.capture, models: models))
    }
}
