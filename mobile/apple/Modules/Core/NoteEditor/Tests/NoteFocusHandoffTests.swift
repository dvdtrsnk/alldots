import XCTest

@testable import NoteEditor

@MainActor
final class NoteFocusHandoffTests: XCTestCase {

    private var focused = 0

    private func handoff() -> NoteFocusHandoff {
        NoteFocusHandoff(window: .milliseconds(200), takes: .milliseconds(20), settles: .milliseconds(20))
    }

    private func focus() { focused += 1 }

    func testAnEditorTakesTheFocusOnlyOnceTheEditorBeforeItHadTimeToLetGo() async throws {
        let handoff = handoff()
        handoff.appeared(focus: focus)
        XCTAssertEqual(focused, 0)

        try await Task.sleep(for: .milliseconds(120))

        XCTAssertEqual(focused, 1)
    }

    func testALossRightAfterTheEditorAppearedIsAHandoffAndTheFocusIsTakenAgain() async throws {
        let handoff = handoff()
        handoff.appeared(focus: focus)
        try await Task.sleep(for: .milliseconds(80))

        XCTAssertTrue(handoff.lost(focus: focus))
        XCTAssertTrue(handoff.lost(focus: focus))
        try await Task.sleep(for: .milliseconds(120))

        XCTAssertEqual(focused, 2, "the first focus, and one more for the two losses that came before it was taken")
    }

    func testALossAfterTheWindowIsThePersonLeavingAndTakesNothingBack() async throws {
        let handoff = handoff()
        handoff.appeared(focus: focus)
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertFalse(handoff.lost(focus: focus))
        try await Task.sleep(for: .milliseconds(120))

        XCTAssertEqual(focused, 1)
    }

    func testALossOfAnEditorThatNeverAppearedIsNotAHandoff() {
        XCTAssertFalse(handoff().lost(focus: focus))
    }

    func testALossAfterTheEditorWentAwayIsNotAHandoff() async throws {
        let handoff = handoff()
        handoff.appeared(focus: focus)
        handoff.cancel()

        XCTAssertFalse(handoff.lost(focus: focus))
        try await Task.sleep(for: .milliseconds(120))

        XCTAssertEqual(focused, 0)
    }

    func testAnEditorThatWentAwayTakesNoFocus() async throws {
        let handoff = handoff()
        handoff.appeared(focus: focus)
        handoff.cancel()

        try await Task.sleep(for: .milliseconds(120))

        XCTAssertEqual(focused, 0)
    }
}
