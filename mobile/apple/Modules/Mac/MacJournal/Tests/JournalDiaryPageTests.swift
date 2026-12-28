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

    func testTheDiaryAsksOnceMoreAfterMidnightAlsoWhenItWasDrawnAgainMeanwhile() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        show(diary, midnightRetry: .milliseconds(300))
        try await wait { diary.observations == 1 }
        NotificationCenter.default.post(name: .NSCalendarDayChanged, object: nil)
        try await wait { diary.actions == [.retry] }
        diary.publish(state(on: "2026-12-23", today: "2026-12-23"))
        try await wait { diary.actions == [.retry, .retry] }
    }

    // MARK: - Opened on a period
    func testAPageOpensInThePeriodThatShowsIt() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        let week = JournalPageRef(kind: .week, period: "2026-W42")
        show(diary, ref: week)
        try await wait { !diary.actions.isEmpty }
        XCTAssertEqual(diary.actions, [.openPage(week)])
    }

    func testTheWeekItWasOpenedOnIsOpenAlsoWhenItHoldsToday() async throws {
        let month = JournalSelection(kind: .month, start: "2026-12-01")
        let weeks = [("2026-W51", "2026-12-14", "2026-12-20"), ("2026-W52", "2026-12-21", "2026-12-27")].map { week in
            JournalWeek(
                number: Int(week.0.suffix(2)) ?? 0, firstDay: week.1, lastDay: week.2,
                page: JournalPage(ref: JournalPageRef(kind: .week, period: week.0))
            )
        }
        for opened in ["2026-W51", "2026-W52"] {
            var state = JournalState(phase: .content, selection: month, today: "2026-12-22", shown: month)
            state.weeks = weeks
            var notes: Set<String> = []
            show(
                ScriptedJournalScreenModel(state: state), ref: JournalPageRef(kind: .week, period: opened),
                onNote: { notes.insert($0) }
            )
            try await wait { notes == [opened, "2026-W52"] }
        }
    }

    // MARK: - Axis
    func testAClickOnTheSelectedPeriodBringsTheAxisBackToIt() async throws {
        var state = state(on: "2026-12-22", today: "2026-12-22")
        state.selection = JournalSelection(kind: .month, start: "2026-12-01")
        state.axis = [.years(2024...2028), JournalAxisRow(kind: .month, cells: (2024...2028).flatMap {
            JournalAxisRow.months(year: $0).cells
        })]
        let diary = ScriptedJournalScreenModel(state: state)
        show(diary)
        let axis = try XCTUnwrap(axisView(in: window?.contentView))
        try await wait { axis.cursor != nil }
        axis.reducesMotion = true
        axis.place(at: try XCTUnwrap(JournalDay.epochDay("2025-05-01")))
        axis.onSelect(.axis(.month, year: 2026, month: 12, day: 1), [])
        XCTAssertEqual(axis.cursor, axis.anchor)
        XCTAssertEqual(diary.actions, [.select(kind: .month, start: "2026-12-01")])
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

    // MARK: - Shared projects
    func testTheTargetOfACapturedItemAndTheOrderOfTheEventsNameTheirTenant() async throws {
        let diary = ScriptedJournalScreenModel(state: state(on: "2026-12-22", today: "2026-12-22"))
        let shell = RecordingMacNavigator()
        show(diary, navigator: shell.navigator)
        try await wait { diary.observations == 1 }
        diary.emit(.openItem(itemId: "t", databaseKey: "tasks", spaceId: "s"))
        diary.emit(.openItem(itemId: "u", databaseKey: "tasks", spaceId: nil))
        try await wait { shell.calls.count == 2 }
        let opened: [MacDestination] = [
            .item(id: "t", databaseKey: "tasks", spaceId: "s"), .item(id: "u", databaseKey: "tasks")
        ]
        XCTAssertEqual(shell.calls, opened.map { .open($0, $0.naturalDisposition) })
        XCTAssertEqual(
            [JournalEvent(id: "a", title: "A", spaceId: "s"), JournalEvent(id: "b", title: "B")].map(\.destination),
            [.item(kind: .event, id: "a", spaceId: "s"), .item(kind: .event, id: "b")]
        )
    }

    func testTheProjectsThatCouldNotBeReadAreNamedWithTheEventsFoldedAndOpen() async throws {
        let key = "journal.events.isOpen"
        let before = UserDefaults.standard.object(forKey: key)
        defer { UserDefaults.standard.set(before, forKey: key) }
        var content = state(on: "2026-12-22", today: "2026-12-22")
        content.unavailableProjects = ["Cottage"]
        XCTAssertEqual(content.content?.unavailableProjects, ["Cottage"])
        for isOpen in [false, true] {
            UserDefaults.standard.set(isOpen, forKey: key)
            show(ScriptedJournalScreenModel(state: content))
            window?.orderFrontRegardless()
            try await wait { identifiers(of: window?.contentView).contains(MacJournalIdentifiers.eventsUnavailable) }
        }
    }

    private func identifiers(of view: NSView?) -> Set<String> {
        func walk(_ element: AnyObject) -> [AnyObject] {
            [element] + (element.accessibilityChildren?() ?? []).flatMap { walk($0 as AnyObject) }
        }
        return Set((view.map { walk($0) } ?? []).compactMap { $0.accessibilityIdentifier?() })
    }

    // MARK: - Helpers
    private func show(
        _ diary: ScriptedJournalScreenModel, capture: ScriptedInboxCaptureScreenModel? = nil,
        ref: JournalPageRef? = nil, midnightRetry: Duration = .seconds(330),
        navigator: MacNavigator? = nil,
        onNote: @escaping @MainActor (String) -> Void = { _ in }
    ) {
        let models = ScriptedScreenModelFactory()
        models.journal = { _ in diary }
        models.inboxCapture = { capture ?? ScriptedInboxCaptureScreenModel(state: InboxCaptureState()) }
        models.noteEditor = { source in
            if case .journal(_, let period) = source { onNote(period) }
            return ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, maxIndent: 5))
        }
        let page = JournalDiaryPage(ref: ref, models: models, midnightRetry: midnightRetry)
            .environment(\.screenModels, models)
            .environment(\.macNavigator, navigator ?? RecordingMacNavigator().navigator)
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 600), styleMask: [], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page)
        window.contentView?.layoutSubtreeIfNeeded()
        self.window = window
    }

    private func axisView(in view: NSView?) -> JournalAxisNSView? {
        guard let view else { return nil }
        if let axis = view as? JournalAxisNSView { return axis }
        return view.subviews.lazy.compactMap { self.axisView(in: $0) }.first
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
