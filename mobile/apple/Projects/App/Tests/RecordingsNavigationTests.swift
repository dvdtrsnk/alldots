import CoreKit
import NavigatorUI
import OverviewFeature
import XCTest

@testable import Alldots

/// The routes of the recordings, the transcript and the page of an event: which stack they reach and how, and the
/// event sheet's own stack, which covers the stack of its tab while the sheet shows its page.
final class RecordingsNavigationTests: XCTestCase {

    // MARK: - Overview
    @MainActor
    func testTheRecordingsRowOfTheOverviewPushesTheRecordingsOntoTheOverviewStack() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppOverviewRouter(context: context).show(.recordings)
        XCTAssertEqual(overview.pushed, [.recordings(tab: .overview)])
    }

    // MARK: - Recordings
    @MainActor
    func testATranscriptAndTheNotesOfTheEventAreLeftOnTheStackOfTheTabThatAsked() {
        let context = NavigationContext()
        let overview = StackSpy()
        let calendar = StackSpy()
        context.register(overview, for: .overview)
        context.register(calendar, for: .calendar)
        let router = AppRecordingsRouter(context: context, tab: .calendar)
        router.showTranscript(recordingId: "r1", spaceId: nil)
        router.showNotes(eventId: "e1")
        XCTAssertEqual(
            calendar.pushed,
            [.transcript(recordingId: "r1", tab: .calendar), .notes(itemId: "e1", tab: .calendar)]
        )
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testTheEventOfATranscriptOpensItsSheetOnItsPage() {
        let context = NavigationContext()
        let calendar = StackSpy()
        context.register(calendar, for: .calendar)
        AppRecordingsRouter(context: context, tab: .calendar).showEvent(eventId: "e1")
        XCTAssertEqual(calendar.sheets, [.details(ItemDetailsTarget(kind: .event, id: "e1"))])
        guard case .details(let target) = calendar.sheets.first else { return XCTFail("No sheet") }
        XCTAssertEqual(target.opening, .page)
        XCTAssertTrue(calendar.pushed.isEmpty)
    }

    @MainActor
    func testATaskAndTheEventOfThePageOpenTheirPodrobnostiAsSheets() {
        let context = NavigationContext()
        let calendar = StackSpy()
        context.register(calendar, for: .calendar)
        let router = AppRecordingsRouter(context: context, tab: .calendar)
        router.showTask(taskId: "t1")
        router.showEventDetails(eventId: "e1")
        XCTAssertEqual(
            calendar.sheets,
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1")),
                .details(ItemDetailsTarget(kind: .event, id: "e1"))
            ]
        )
        XCTAssertTrue(calendar.pushed.isEmpty)
    }

    /// A row of the merged list names the space of its recording; without one, also from the page of an event, the
    /// recording is the person's own.
    @MainActor
    func testATranscriptFromThePersonsListOpensInTheSpaceItNames() {
        let context = NavigationContext()
        let calendar = StackSpy()
        context.register(calendar, for: .calendar)
        let router = AppRecordingsRouter(context: context, tab: .calendar)
        router.showTranscript(recordingId: "r1", spaceId: "s1")
        router.showTranscript(recordingId: "r2", spaceId: nil)
        XCTAssertEqual(
            calendar.pushed,
            [
                .transcript(recordingId: "r1", tab: .calendar, space: "s1"),
                .transcript(recordingId: "r2", tab: .calendar)
            ]
        )
    }

    // MARK: - The event sheet's own stack
    @MainActor
    func testWhatThePageOfTheSheetOpensGoesIntoTheSheetUntilItCloses() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let sheet = StackSpy()
        context.register(calendar, for: .calendar)
        let router = AppRecordingsRouter(context: context, tab: .calendar)
        context.cover(.calendar, with: sheet)
        router.showTranscript(recordingId: "r1", spaceId: nil)
        router.showTask(taskId: "t1")
        XCTAssertEqual(sheet.pushed, [.transcript(recordingId: "r1", tab: .calendar)])
        XCTAssertEqual(sheet.sheets, [.details(ItemDetailsTarget(kind: .task, id: "t1"))])
        XCTAssertTrue(calendar.pushed.isEmpty)
        XCTAssertTrue(calendar.sheets.isEmpty)
        context.uncover(.calendar, from: sheet)
        router.showNotes(eventId: "e1")
        XCTAssertEqual(calendar.pushed, [.notes(itemId: "e1", tab: .calendar)])
        XCTAssertEqual(sheet.pushed, [.transcript(recordingId: "r1", tab: .calendar)])
    }

    @MainActor
    func testASheetOverTheSheetGivesBackTheStackItCoveredAndNotTheTabs() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let outer = StackSpy()
        let inner = StackSpy()
        context.register(calendar, for: .calendar)
        context.cover(.calendar, with: outer)
        context.cover(.calendar, with: outer)
        context.cover(.calendar, with: inner)
        context.uncover(.calendar, from: inner)
        XCTAssertTrue(context.stack(for: .calendar) === outer)
        context.uncover(.calendar, from: inner)
        XCTAssertTrue(context.stack(for: .calendar) === outer, "A sheet no longer on top gives back nothing")
        context.uncover(.calendar, from: outer)
        XCTAssertTrue(context.stack(for: .calendar) === calendar)
    }

    @MainActor
    func testClosingEverythingAlsoClosesTheSheetThatCoversATab() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let sheet = StackSpy()
        context.register(calendar, for: .calendar)
        context.cover(.calendar, with: sheet)
        context.dismissAllPresented()
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(sheet.dismissals, 1)
    }
}

// MARK: - Spies
@MainActor
private final class StackSpy: StackNavigating {

    // MARK: - Properties
    private(set) var pushed: [AppDestination] = []
    private(set) var sheets: [AppDestination] = []
    private(set) var dismissals = 0

    var top: AppDestination? { pushed.last }

    // MARK: - Protocol conformance
    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {
        dismissals += 1
    }
}
