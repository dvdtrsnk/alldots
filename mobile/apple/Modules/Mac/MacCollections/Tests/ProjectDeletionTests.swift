import AppKit
import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

/// The pages hand the deletion of a project to their context.
@MainActor
final class ProjectDeletionTests: XCTestCase {

    func testTheListAsksHowAProjectIsSharedAndOnlyAProject() async throws {
        for (key, expected) in [("projects", ["p"]), ("tasks", [])] {
            var asked: [String] = []
            let models = ScriptedScreenModelFactory()
            models.collection = { _ in
                ScriptedCollectionScreenModel(state: CollectionState(
                    phase: .content,
                    header: CollectionHeader(
                        databaseId: "db", key: key, name: key, icon: nil, color: nil, searchPlaceholder: nil
                    )
                ))
            }
            models.item = { _, _ in ScriptedItemScreenModel(state: ItemState(phase: .content)) }
            models.projectSharing = { id in
                asked.append(id)
                return ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
            }
            let target = CollectionTarget.whole(databaseKey: key, databaseId: nil)
            MacCollectionPage(target: target, models: models, sharing: models).delete(["p"], "Alldots")
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(asked, expected, key)
        }
    }

    func testTheCommandOfTheItemPageAsksHowAProjectIsShared() async throws {
        var asked: [String] = []
        let item = ScriptedItemScreenModel(state: ItemState(phase: .content))
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in item }
        models.projectSharing = { id in
            asked.append(id)
            return ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
        }
        let context = MacPageContext(destination: .item(id: "p", databaseKey: "projects"), placement: .tab)
        let window = shown(MacItemPage(
            itemId: "p", databaseKey: "projects", spaceId: nil, models: models, sharing: models
        ), in: context)
        try await wait { context.commands.contains { $0.id == "item.delete" } }
        context.commands.first { $0.id == "item.delete" }?.action()
        try await wait { item.actions.contains(.deletion(.request)) }
        XCTAssertEqual(asked, ["p"])
        window.contentView = nil
        window.close()
    }

    func testAPageThatLeftTheScreenDeletesNothing() async throws {
        let item = ScriptedItemScreenModel(state: ItemState(phase: .content))
        let sharing = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in item }
        models.projectSharing = { _ in sharing }
        let context = MacPageContext(destination: .item(id: "p", databaseKey: "projects"), placement: .tab)
        let window = shown(MacItemPage(
            itemId: "p", databaseKey: "projects", spaceId: nil, models: models, sharing: models
        ), in: context)
        try await wait { context.commands.contains { $0.id == "item.delete" } }
        context.commands.first { $0.id == "item.delete" }?.action()
        try await Task.sleep(for: .milliseconds(50))
        context.isActive = false
        sharing.publish(ProjectSharingState(phase: .none))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(item.actions.contains(.deletion(.request)))
        window.contentView = nil
        window.close()
    }

    private func shown(_ page: some View, in context: MacPageContext) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page.environment(\.macPageContext, context))
        window.orderFrontRegardless()
        return window
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
