import AppKit
import CoreKit
import MacKit
import SwiftUI
import XCTest

@testable import MacTasks

/// The panel that adds a task: what its effects say decides whether it closes.
@MainActor
final class TaskQuickCreateTests: XCTestCase {

    // MARK: - Properties
    private let model = ScriptedTasksScreenModel(state: TasksState())
    private let shell = RecordingMacNavigator()
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 560, height: 200), styleMask: [.titled], backing: .buffered, defer: false
    )

    // MARK: - Tests
    func testARefusedTaskStaysInThePanelAndIsSentOnceMoreUntilItIsAdded() async throws {
        let title = try await show()
        title.insertText("Call", replacementRange: title.selectedRange())
        title.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        title.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        XCTAssertEqual(adds, 1)
        // A failure that is not about the new task leaves the panel as it is.
        model.publish(TasksState(notice: .unavailable))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(shell.calls, [])
        title.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        XCTAssertEqual(adds, 1)

        model.emit(.addRefused(RefusedTask(
            title: "Call", notes: "", date: nil, timeFrom: nil, projectId: nil, flagged: false
        )))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(shell.calls, [])
        XCTAssertEqual(title.string, "Call")
        title.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        XCTAssertEqual(adds, 2)

        model.emit(.added)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(shell.calls, [.endCreate])
    }

    func testATaskWhoseDetailsOpenClosesThePanelWithThem() async throws {
        _ = try await show()
        model.emit(.openDetails(taskId: "t1"))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(shell.calls, [.open(.item(kind: .task, id: "t1"), .peek), .endCreate])
    }

    func testATaskOfASharedProjectOpensItsDetailsInItsTenant() async throws {
        _ = try await show()
        model.emit(.openDetails(taskId: "t1", spaceId: "s"))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(shell.calls, [.open(.item(kind: .task, id: "t1", spaceId: "s"), .peek), .endCreate])
    }

    // MARK: - Helpers
    private var adds: Int { model.actions.filter { if case .add = $0 { true } else { false } }.count }

    private func show() async throws -> WritingTextView {
        let models = ScriptedScreenModelFactory()
        models.tasks = { [model] _ in model }
        let view = TaskQuickCreate(projectId: nil, models: models).environment(\.macNavigator, shell.navigator)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.contentView?.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        return try XCTUnwrap(title(in: window.contentView))
    }

    private func title(in view: NSView?) -> WritingTextView? {
        guard let view else { return nil }
        if let field = view as? WritingTextView, field.accessibilityIdentifier() == MacTasksIdentifiers.cardTitle {
            return field
        }
        return view.subviews.lazy.compactMap { self.title(in: $0) }.first
    }
}
