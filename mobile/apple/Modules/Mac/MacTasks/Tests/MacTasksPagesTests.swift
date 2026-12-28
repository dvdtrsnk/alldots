import AppKit
import CoreKit
import MacKit
@testable import MacTasks
import SwiftUI
import XCTest

@MainActor
final class MacTasksPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.view(for: .tasks(), models: models))
        XCTAssertNotNil(MacTasksPages.view(for: .item(kind: .task, id: "t1"), models: models))
        XCTAssertNotNil(MacTasksPages.view(for: .item(kind: .event, id: "e1"), models: models))
        for other in [MacDestination.habits, .calendar(), .meeting(eventId: "e1"), .project(id: "p1")] {
            XCTAssertNil(MacTasksPages.view(for: other, models: models))
        }
    }

    func testTheListOfASpaceIsNotOffered() {
        XCTAssertEqual(TasksTab.offered, [.today, .planned, .all])
    }

    func testItCreatesTasksAndNothingElse() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.quickCreate(.task(projectId: "p1"), models: models))
        XCTAssertNil(MacTasksPages.quickCreate(.project(parentId: nil), models: models))
    }

    func testAMemberWhoOnlyReadsIsOfferedNoNewTask() async throws {
        for readOnly in [false, true] {
            let models = ScriptedScreenModelFactory()
            models.tasks = { _ in ScriptedTasksScreenModel(state: TasksState(phase: .content, readOnly: readOnly)) }
            let context = MacPageContext(destination: .tasks(), placement: .tab)
            let view = try XCTUnwrap(MacTasksPages.view(for: .tasks(), models: models))
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 900, height: 600), styleMask: .titled, backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentView = NSHostingView(rootView: view.environment(\.macPageContext, context))
            window.orderFrontRegardless()
            for _ in 0..<300 where context.commands.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(context.commands.contains { $0.id == "tasks.new" }, !readOnly, "readOnly \(readOnly)")
            window.close()
        }
    }

    func testAPageOfATenantAsksItsModelsAndNeverThePersonalOnes() async throws {
        for spaceId in [nil, "s"] {
            let models = ScriptedScreenModelFactory()
            var asked: [String?] = []
            models.itemDetails = { _, _ in
                asked.append(nil)
                return ScriptedItemDetailsScreenModel(state: ItemDetailsState())
            }
            models.space = { id in
                let space = ScriptedSpaceScreenModelFactory(id)
                space.itemDetails = { _, _ in
                    asked.append(id)
                    return ScriptedItemDetailsScreenModel(state: ItemDetailsState())
                }
                return space
            }
            let shown = try show(.item(kind: .task, id: "i", spaceId: spaceId), models: models)
            for _ in 0..<300 where asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(asked, [spaceId])
            shown.window.close()
        }
    }

    /// The shell replaces the page of an item moved under its own id. A stored occurrence gets a new id, and a moved
    /// series is followed by the id the page has.
    func testAnItemThatMovedUnderAnotherIdIsFollowedIntoItsTenant() async throws {
        for (kind, expected) in [(ItemKind.task, "new"), (.event, "i")] {
            let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(phase: .content, kind: kind, title: "T"))
            let models = ScriptedScreenModelFactory()
            models.itemDetails = { _, _ in model }
            let shown = try show(.item(kind: kind, id: "i"), models: models)
            for _ in 0..<300 where model.observations == 0 { try await Task.sleep(for: .milliseconds(10)) }
            model.emit(.moved(itemId: "i", spaceId: "s"))
            model.emit(.moved(itemId: "new", spaceId: "s"))
            for _ in 0..<300 where shown.shell.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(
                shown.shell.calls, [.open(.item(kind: kind, id: expected, spaceId: "s"), .current)], "\(kind)"
            )
            shown.window.close()
        }
    }

    private func show(
        _ destination: MacDestination, models: ScriptedScreenModelFactory
    ) throws -> (window: NSWindow, shell: RecordingMacNavigator) {
        let shell = RecordingMacNavigator()
        let view = try XCTUnwrap(MacTasksPages.view(for: destination, models: models))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 600), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view.environment(\.macNavigator, shell.navigator))
        window.orderFrontRegardless()
        return (window, shell)
    }
}
