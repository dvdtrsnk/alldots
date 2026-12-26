import CoreKit
import OverviewFeature
import XCTest

@testable import Alldots

/// The recordings and the transcripts of a shared space: the Recordings row of its overview, the routes that stay in
/// the space, and the models of its screens, which come from the space's factory and never from the person's own data.
final class SpaceRecordingsNavigationTests: XCTestCase {

    // MARK: - Routes
    @MainActor
    func testTheRecordingsRowOfASpaceOverviewPushesTheRecordingsOfThatSpace() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)

        AppOverviewRouter(context: context, space: "s1").show(.recordings)

        XCTAssertEqual(overview.pushed, [.recordings(tab: .overview, space: "s1")])
    }

    @MainActor
    func testARecordingOfASpaceOpensItsTranscriptAndTheTaskAndEventSheetsInTheSpaceButNotTheNotesOfTheEvent() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let router = AppRecordingsRouter(context: context, tab: .overview, space: "s1")

        router.showTranscript(recordingId: "r1")
        router.showEvent(eventId: "e1")
        router.showNotes(eventId: "e1")
        router.showTask(taskId: "t1")
        router.showEventDetails(eventId: "e1")

        XCTAssertEqual(overview.pushed, [.transcript(recordingId: "r1", tab: .overview, space: "s1")])
        XCTAssertEqual(
            overview.sheets,
            [
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .page, space: "s1")),
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")),
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, space: "s1"))
            ]
        )
        let openings = overview.sheets.compactMap { sheet -> EventSheetPage? in
            guard case .details(let target) = sheet else { return nil }
            return target.opening
        }
        XCTAssertEqual(openings, [.page, .details, .details])
    }
}
