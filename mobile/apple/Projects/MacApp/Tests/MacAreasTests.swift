@testable import AlldotsMac
import MacKit
import XCTest

@MainActor
final class MacAreasTests: XCTestCase {

    func testEveryPageOfTheAreasIsShownByExactlyOneOfThem() {
        let models = ScriptedScreenModelFactory()
        let pages: [MacDestination] = [
            .inbox, .mail(), .mailThread(id: "m"), .mailCompose(.new), .projectMailSignals(projectId: "p"),
            .journal(), .calendar(), .invitations, .tasks(), .item(kind: .task, id: "t"), .item(kind: .event, id: "e"),
            .allProjects, .project(id: "p"), .semp(.chats), .projectAgent(projectId: "p"), .habits,
            .habit(seriesId: "h"), .sleep(), .recordings, .transcript(recordingId: "r"), .meeting(eventId: "e"),
            .note(itemId: "n"), .trash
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

    func testTheAppHasASharingSheetForAProject() {
        let factory = MacPageFactory(models: ScriptedScreenModelFactory(), areas: MacAppComposition.areas)
        XCTAssertNotNil(factory.sharing(projectId: "p"))
    }
}
