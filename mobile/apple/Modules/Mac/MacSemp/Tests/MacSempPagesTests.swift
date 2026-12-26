import MacKit
@testable import MacSemp
import XCTest

@MainActor
final class MacSempPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        let places: [MacSempPlace] = [.latest, .chats, .approvals, .status, .run(id: "r", messageId: nil)]
        for place in places { XCTAssertNotNil(MacSempPages.view(for: .semp(place), models: models), "\(place)") }
        XCTAssertNotNil(MacSempPages.view(for: .projectAgent(projectId: "p"), models: models))
        XCTAssertNil(MacSempPages.view(for: .habits, models: models))
    }

    func testAPageOfATenantHasNoPageYetAndARunOfOneShowsAPlaceholder() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNil(MacSempPages.view(for: .projectAgent(projectId: "p", spaceId: "s"), models: models))
        XCTAssertNotNil(MacSempPages.view(for: .semp(.run(id: "r", messageId: nil, spaceId: "s")), models: models))
    }
}
