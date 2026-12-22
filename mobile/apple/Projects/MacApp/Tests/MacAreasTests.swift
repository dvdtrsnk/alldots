@testable import AlldotsMac
import CoreKit
import MacKit
import XCTest

@MainActor
final class MacAreasTests: XCTestCase {

    func testEveryPageOfTheAreasIsShownByExactlyOneOfThem() {
        let models = ScriptedScreenModelFactory()
        let pages: [MacDestination] = [
            .inbox, .journal(), .calendar(), .invitations, .tasks(), .item(kind: .task, id: "t"),
            .item(kind: .event, id: "e"), .meeting(eventId: "e"), .allProjects, .project(id: "p"),
            .note(itemId: "n"), .mail(), .mailThread(id: "m"), .mailCompose(.new), .projectMailSignals(projectId: "p"),
            .semp(.chats), .projectAgent(projectId: "p"), .habits, .sleep(), .recordings, .transcript(recordingId: "r"),
            .trash
        ]
        for page in pages {
            let areas = MacAppComposition.areas.filter { $0.view(for: page, models: models) != nil }
            XCTAssertEqual(areas.count, 1, "\(page) is shown by \(areas)")
        }
    }

    /// The start page and the parts that are not built are the shell's own, and the settings have their own window.
    func testNoAreaShowsThePagesOfTheShellAndOfTheSettings() {
        let factory = MacPageFactory(models: ScriptedScreenModelFactory(), areas: MacAppComposition.areas)
        XCTAssertNil(factory.view(for: .start))
        XCTAssertNil(factory.view(for: .pending(.finance)))
        XCTAssertNil(factory.view(for: .settings(.devices)))
    }
}
