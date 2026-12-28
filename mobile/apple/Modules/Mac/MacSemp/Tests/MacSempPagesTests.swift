import CoreKit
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

    func testAPageOfATenantAsksThatTenantAndAPageOfTheOwnAsksTheApp() async throws {
        let models = ScriptedScreenModelFactory()
        var asked: [String] = []
        models.sempProjectAgent = { _ in
            asked.append("personal agent")
            return ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .loading))
        }
        models.sempRun = { _, _ in
            asked.append("personal run")
            return ScriptedSempRunScreenModel(state: SempRunState(phase: .loading))
        }
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.sempProjectAgent = { _ in
                asked.append("\(spaceId) agent")
                return ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .loading))
            }
            space.sempRun = { _, _ in
                asked.append("\(spaceId) run")
                return ScriptedSempRunScreenModel(state: SempRunState(phase: .loading))
            }
            return space
        }
        for destination in [
            MacDestination.projectAgent(projectId: "p", spaceId: "s"),
            .semp(.run(id: "r", messageId: nil, spaceId: "s")),
            .projectAgent(projectId: "q"), .semp(.run(id: "q", messageId: nil))
        ] {
            let before = asked.count
            let page = try ShownPage(MacSempPages.view(for: destination, models: models))
            await page.until { asked.count > before }
            page.close()
        }
        XCTAssertEqual(asked, ["s agent", "s run", "personal agent", "personal run"])
    }
}
