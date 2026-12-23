import CoreKit
@testable import MacRecordings
import XCTest

/// What is typed and moved on the pages of the recordings, and what they say.
@MainActor
final class RecordingEditsTests: XCTestCase {

    // MARK: - New task
    func testATaskThatWasNotAddedComesBackIntoTheField() {
        var draft = MeetingTaskDraft()
        draft.text = "Call Eva"
        XCTAssertEqual(draft.send(), "Call Eva")
        XCTAssertEqual(draft.text, "")
        draft.finish(failed: true)
        XCTAssertEqual(draft.text, "Call Eva")
    }

    func testATaskThatWasAddedOrIsFollowedByAnotherDoesNotComeBack() {
        var draft = MeetingTaskDraft()
        draft.text = "Call Eva"
        XCTAssertNotNil(draft.send())
        draft.finish(failed: false)
        draft.finish(failed: true)
        XCTAssertEqual(draft.text, "")
        draft.text = "Call Eva"
        XCTAssertNotNil(draft.send())
        draft.text = "Write"
        draft.finish(failed: true)
        XCTAssertEqual(draft.text, "Write")
    }

    func testABlankTaskIsNotSentAndStays() {
        var draft = MeetingTaskDraft()
        draft.text = "  "
        XCTAssertNil(draft.send())
        XCTAssertEqual(draft.text, "  ")
    }

    // MARK: - Player
    func testAHeldSliderMovesThePlayerOnceItIsLetGo() {
        var scrub = TranscriptScrub()
        scrub.hold()
        XCTAssertNil(scrub.letGo(), "It was not moved")
        scrub.hold()
        XCTAssertNil(scrub.move(to: 10))
        XCTAssertNil(scrub.move(to: 12))
        XCTAssertEqual(scrub.position, 12)
        XCTAssertEqual(scrub.letGo(), 12)
        XCTAssertNil(scrub.position)
    }

    func testASliderMovedWithoutBeingHeldMovesThePlayerAtOnce() {
        var scrub = TranscriptScrub()
        XCTAssertEqual(scrub.move(to: 7), 7)
        XCTAssertNil(scrub.position, "The slider follows the player again")
    }

    // MARK: - Transcript
    func testATranscriptIsFinishedOnceThereAreWordsAlsoWhenASearchFindsNone() {
        XCTAssertFalse(TranscriptState(phase: .content, status: .processing).isFinished)
        XCTAssertFalse(TranscriptState(phase: .content, status: .error).isFinished)
        XCTAssertTrue(TranscriptState(phase: .content, status: .done).isFinished)
        XCTAssertTrue(TranscriptState(phase: .content, status: .processing, query: "x").isFinished)
    }

    // MARK: - Dates
    func testAMomentAndADueDateAreWrittenInTheLocale() throws {
        let english = Locale(identifier: "en_US")
        let prague = try XCTUnwrap(TimeZone(identifier: "Europe/Prague"))
        for iso in ["2026-10-16T08:02:00Z", "2026-10-16T08:02:00.120Z"] {
            let when = try XCTUnwrap(RecordingFormatting.when(iso, locale: english, timeZone: prague))
            XCTAssertTrue(when.contains("Fri") && when.contains("10:02"), when)
        }
        XCTAssertEqual(RecordingFormatting.due("2026-10-16", locale: english), "10/16")
        XCTAssertEqual(RecordingFormatting.day("2026-10-16T23:30:00Z", locale: english, timeZone: prague), "10/17/2026")
        XCTAssertEqual(RecordingFormatting.eventDay("2026-10-16", locale: english), "Friday, October 16, 2026")
    }
}
