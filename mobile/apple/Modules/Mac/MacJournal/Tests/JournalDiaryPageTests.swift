import AppKit
import CoreKit
@testable import MacJournal
import MacKit
import SwiftUI
import XCTest

@MainActor
final class JournalDiaryPageTests: XCTestCase {

    // MARK: - Properties
    private var window: NSWindow?

    // MARK: - Set up
    override func tearDown() async throws {
        window?.contentView = nil
        window = nil
    }

    // MARK: - A new day
    func testTheDiaryReadsItsPeriodAgainWhenTheDateChangesAndWhenTheAppComesBack() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        show(diary)
        try await wait { diary.observations == 1 }
        for name in [Notification.Name.NSCalendarDayChanged, NSApplication.didBecomeActiveNotification] {
            let sent = diary.actions.count
            NotificationCenter.default.post(name: name, object: nil)
            try await wait { diary.actions.count > sent }
            XCTAssertEqual(diary.actions.last, .retry, name.rawValue)
        }
    }

    // MARK: - Opened on a period
    func testAWeekOpensInItsMonth() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        show(diary, ref: JournalPageRef(kind: .week, period: "2026-W42"))
        try await wait { !diary.actions.isEmpty }
        XCTAssertEqual(diary.actions, [.select(kind: .month, start: "2026-10-01")])
    }

    func testAPageShownAgainStaysWhereThePersonWent() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        show(diary, ref: JournalPageRef(kind: .week, period: "2026-W42"))
        try await wait { diary.actions.count == 1 }
        let page = window?.contentView
        window?.contentView = nil
        window?.contentView = page
        try await wait { diary.observations == 2 }
        XCTAssertEqual(diary.actions.count, 1)
    }

    // MARK: - Capturing
    func testTheDayIsReadAgainAfterACaptureAndAfterAChangeOfAnItem() async throws {
        for effect in [InboxCaptureEffect.captured, .changed] {
            let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
            let capture = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
            show(diary, capture: capture)
            try await wait { capture.observations == 1 }
            XCTAssertEqual(diary.actions, [])
            capture.emit(effect)
            try await wait { !diary.actions.isEmpty }
            XCTAssertEqual(diary.actions, [.retry])
        }
    }

    // MARK: - Helpers
    private func show(
        _ diary: ScriptedJournalScreenModel, capture: ScriptedInboxCaptureScreenModel? = nil,
        ref: JournalPageRef? = nil
    ) {
        let models = ScriptedScreenModelFactory()
        models.journal = { _ in diary }
        models.inboxCapture = { capture ?? ScriptedInboxCaptureScreenModel(state: InboxCaptureState()) }
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 600), styleMask: [], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: JournalDiaryPage(ref: ref, models: models))
        window.contentView?.layoutSubtreeIfNeeded()
        self.window = window
    }

    private func state(on day: String, today: String) -> JournalState {
        let selection = JournalSelection(kind: .day, start: day)
        return JournalState(phase: .content, selection: selection, today: today, shown: selection)
    }

    private func wait(until condition: () -> Bool) async throws {
        for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
