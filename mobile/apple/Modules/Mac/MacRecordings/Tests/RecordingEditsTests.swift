import CoreKit
import MacKit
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
        draft.takeBack("Call Eva")
        XCTAssertEqual(draft.text, "Call Eva")
    }

    func testATaskThatWasAddedOrIsFollowedByAnotherDoesNotComeBack() {
        var draft = MeetingTaskDraft()
        draft.text = "Call Eva"
        XCTAssertNotNil(draft.send())
        draft.takeBack(nil)
        XCTAssertEqual(draft.text, "")
        draft.text = "Call Eva"
        XCTAssertNotNil(draft.send())
        draft.text = "Write"
        draft.takeBack("Call Eva")
        XCTAssertEqual(draft.text, "Write")
    }

    func testAddingATaskWaitsForItsEndAndTellsARefusal() async {
        for refused in ["Call Eva", nil] {
            let model = ScriptedMeetingScreenModel(state: MeetingState(phase: .content, working: true))
            let store = MeetingStore(model)
            var isOver = false
            let adding = Task { @MainActor in
                let title = await store.addTask("Call Eva")
                isOver = true
                return title
            }
            try? await Task.sleep(for: .milliseconds(150))
            XCTAssertEqual(model.actions, [.addTask(title: "Call Eva")])
            XCTAssertFalse(isOver, "the change still runs")
            model.publish(MeetingState(phase: .content, refusedTask: refused))
            let title = await adding.value
            XCTAssertEqual(title, refused)
        }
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

    // MARK: - Bringing in
    func testBringingASpeakerInIsAWriteThatIsWaitedFor() {
        var state = TranscriptState(phase: .content, status: .done)
        state.bring = BringQuestion(
            name: "Eva", kind: .person, hasNotes: false, companies: 0, files: 0, phase: .bringing
        )
        let model = ScriptedTranscriptScreenModel(state: state)
        let store = TranscriptStore(model)

        store.write(.confirmBring)

        XCTAssertEqual(model.actions, [.confirmBring])
        XCTAssertTrue(MacPageWork.shared.isWriting)
        model.publish(TranscriptState(phase: .content, status: .done))
    }
}
