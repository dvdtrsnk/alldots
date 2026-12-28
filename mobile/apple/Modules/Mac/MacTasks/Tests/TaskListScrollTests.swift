import CoreKit
import MacKit
@testable import MacTasks
import SwiftUI
import XCTest

/// While fingers move the list its rows do not react to the pointer, and they do again however the movement ends.
@MainActor
final class TaskListScrollTests: XCTestCase {

    // MARK: - Phases
    func testOnlyAListThatFingersMoveIsMoving() {
        let gesture: [(ScrollPhase, Bool)] = [
            (.idle, false), (.tracking, false), (.interacting, true), (.decelerating, true), (.animating, false)
        ]
        for (phase, moves) in gesture {
            let scroll = TaskListScroll()
            scroll.changed(to: phase)
            XCTAssertFalse(scroll.isMoving, "\(phase) before the content is at another place")
            scroll.moved()
            XCTAssertEqual(scroll.isMoving, moves, "\(phase)")
        }
    }

    func testAScrollTheAppMakesEndsTheMovement() {
        for phase in [ScrollPhase.idle, .animating] {
            let scroll = TaskListScroll()
            scroll.changed(to: .decelerating)
            scroll.moved()
            scroll.changed(to: phase)
            XCTAssertFalse(scroll.isMoving, "\(phase)")
            scroll.moved()
            XCTAssertFalse(scroll.isMoving, "The content the app moves in \(phase)")
        }
    }

    func testAListThatStandsStillDoesNotMoveWhateverItsPhase() async throws {
        let scroll = TaskListScroll()
        scroll.changed(to: .decelerating)
        for _ in 0..<8 {
            scroll.moved()
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(scroll.isMoving, "It moved all the time")
        await until { !scroll.isMoving }
        XCTAssertFalse(scroll.isMoving)
        scroll.moved()
        XCTAssertTrue(scroll.isMoving, "The fingers go on")
    }

    // MARK: - In the page
    func testARowTakesAClickAfterItsListWasReplacedInTheMiddleOfAMovement() async throws {
        let list = try await ShownList()
        defer { list.close() }
        try await list.checkARow()
        XCTAssertEqual(list.checks, 1, "At rest")
        try await list.scrollWithoutAnEnd()
        try await list.replace()
        try await list.checkARow()
        XCTAssertEqual(list.checks, 2)
    }

    func testARowTakesAClickAfterItsPageWentBehindAnotherInTheMiddleOfAMovement() async throws {
        let list = try await ShownList()
        defer { list.close() }
        try await list.scrollWithoutAnEnd()
        list.host.isHidden = true
        try await Task.sleep(for: .milliseconds(100))
        list.host.isHidden = false
        try await list.checkARow()
        XCTAssertEqual(list.checks, 1)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// The page of tasks with a long list, in a window.
@MainActor
private final class ShownList {

    // MARK: - Properties
    let host: NSHostingView<AnyView>
    private let window: NSWindow
    private let model: ScriptedTasksScreenModel
    private let content: TasksState

    /// How many times the mark of a row was clicked.
    var checks: Int { model.actions.count { if case .toggleDone = $0 { true } else { false } } }

    // MARK: - Init
    init() async throws {
        let rows = (0..<80).map { TaskRow(id: "t\($0)", title: "Task \($0)") }
        content = TasksState(phase: .content, groups: [TaskGroup(kind: .today, rows: rows)], openCount: 80)
        let model = ScriptedTasksScreenModel(state: content)
        self.model = model
        let models = ScriptedScreenModelFactory()
        models.tasks = { _ in model }
        host = NSHostingView(rootView: AnyView(TasksPage(start: TasksStart(), models: models)))
        host.sizingOptions = []
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 500, height: 500), styleMask: .borderless, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        _ = try await scrollView()
    }

    func close() {
        window.contentView = nil
        window.close()
    }

    // MARK: - Methods
    /// Two fingers move the list, and nothing tells that they left it.
    func scrollWithoutAnEnd() async throws {
        let list = try await scrollView()
        let start = list.contentView.bounds.minY
        for step in 0..<12 {
            let event = try XCTUnwrap(CGEvent(
                scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -10, wheel2: 0, wheel3: 0
            ))
            event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
            // 1 is the begin of the gesture, 2 its change.
            event.setIntegerValueField(.scrollWheelEventScrollPhase, value: step == 0 ? 1 : 2)
            list.scrollWheel(with: try XCTUnwrap(NSEvent(cgEvent: event)))
            try await Task.sleep(for: .milliseconds(16))
        }
        XCTAssertGreaterThan(list.contentView.bounds.minY, start + 40, "The fingers moved the list")
    }

    /// The list goes for a message that it did not load, and comes back anew.
    func replace() async throws {
        model.publish(TasksState(phase: .failure(.unavailable)))
        try await Task.sleep(for: .milliseconds(100))
        model.publish(content)
    }

    /// Clicks the mark of a row in the middle of the list once the list is there and at rest.
    func checkARow() async throws {
        try await Task.sleep(for: .milliseconds(500))
        let before = checks
        // The marks have gaps between them, so one of two clicks a little apart is on one.
        for height in [250.0, 260] where checks == before {
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                    with: type, location: NSPoint(x: Self.markX, y: height), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    eventNumber: 0, clickCount: 1, pressure: 1
                )))
                try await Task.sleep(for: .milliseconds(50))
            }
        }
    }

    // MARK: - Helpers
    private static let markX: CGFloat = 34

    private func scrollView() async throws -> NSScrollView {
        func first(in view: NSView) -> NSScrollView? {
            if let found = view as? NSScrollView, let content = found.documentView, content.frame.height > 1_000 {
                return found
            }
            return view.subviews.lazy.compactMap(first).first
        }
        for _ in 0..<300 where first(in: host) == nil { try await Task.sleep(for: .milliseconds(10)) }
        return try XCTUnwrap(first(in: host))
    }
}
