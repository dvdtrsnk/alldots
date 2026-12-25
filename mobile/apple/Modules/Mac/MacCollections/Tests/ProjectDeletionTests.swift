import AppKit
import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

@MainActor
final class ProjectDeletionTests: XCTestCase {

    private var alerts: [MacAlert] = []
    private var isConfirming = true
    private var ran: [String] = []

    func testAProjectThatIsNotSharedOrCannotBeReadIsDeletedAsAnyItem() async throws {
        for phase in [ProjectSharingPhase.none, .error] {
            ran = []
            deletion(ProjectSharingState(phase: phase)).run("p", title: "Alldots") {
                self.ran.append("ordinary")
            } gone: {
                self.ran.append("gone")
            }
            try await wait { ran == ["ordinary"] }
        }
        XCTAssertEqual(alerts, [])
    }

    func testASharedProjectIsNeverDeletedAsAnItemAndThePageLeavesOnceTheServerTookIt() async throws {
        for agrees in [false, true] {
            ran = []
            alerts = []
            isConfirming = agrees
            deletion(ProjectSharingState(phase: .shared)).run("p", title: "Alldots") {
                self.ran.append("ordinary")
            } gone: {
                self.ran.append("gone")
            }
            try await wait { alerts.count == 1 }
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(ran, agrees ? ["gone"] : [])
        }
    }

    func testASecondRequestAsksNothingTwice() async throws {
        let deletion = deletion(ProjectSharingState(phase: .shared))
        isConfirming = false
        for _ in 0..<2 {
            deletion.run("p", title: "Alldots", ordinary: {}, gone: {})
        }
        try await wait { alerts.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(alerts.count, 1)
    }

    func testNothingIsAskedOrDeletedForAPageThatIsGone() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        var deletion: ProjectDeletion? = deletion(model)
        deletion?.run("p", title: "Alldots") {
            self.ran.append("ordinary")
        } gone: {
            self.ran.append("gone")
        }
        try await Task.sleep(for: .milliseconds(50))
        deletion = nil
        try await Task.sleep(for: .milliseconds(50))
        model.publish(ProjectSharingState(phase: .shared))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNil(deletion)
        XCTAssertEqual(alerts, [])
        XCTAssertEqual(ran, [])
    }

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
            MacCollectionPage(target: target, models: models).delete(["p"], "Alldots")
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
        let window = shown(MacItemPage(itemId: "p", databaseKey: "projects", models: models), in: context)
        try await wait { context.commands.contains { $0.id == "item.delete" } }
        context.commands.first { $0.id == "item.delete" }?.action()
        try await wait { item.actions.contains(.deletion(.request)) }
        XCTAssertEqual(asked, ["p"])
        window.contentView = nil
        window.close()
    }

    func testAPageThatGoesWhileTheServerTakesTheProjectIsStillLeft() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
        let models = ScriptedScreenModelFactory()
        models.projectSharing = { _ in model }
        let deletion = ProjectDeletion(MacSharedProjectDeletion(models: models) { _, _ in
            model.publish(ProjectSharingState(phase: .shared, working: true))
            return true
        })
        deletion.run("p", title: "Alldots") {
            self.ran.append("ordinary")
        } gone: {
            self.ran.append("gone")
        }
        try await wait { model.actions == [.end(trash: true)] }
        deletion.cancel()
        model.publish(ProjectSharingState(phase: .ending))
        try await wait { ran == ["gone"] }
    }

    func testAPageThatLeftTheWindowDeletesNothing() async throws {
        let item = ScriptedItemScreenModel(state: ItemState(phase: .content))
        let sharing = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in item }
        models.projectSharing = { _ in sharing }
        let context = MacPageContext(destination: .item(id: "p", databaseKey: "projects"), placement: .tab)
        let window = shown(MacItemPage(itemId: "p", databaseKey: "projects", models: models), in: context)
        try await wait { context.commands.contains { $0.id == "item.delete" } }
        context.commands.first { $0.id == "item.delete" }?.action()
        try await Task.sleep(for: .milliseconds(50))
        window.contentView = nil
        try await wait { context.commands.isEmpty }
        sharing.publish(ProjectSharingState(phase: .none))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(item.actions.contains(.deletion(.request)))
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

    private func deletion(_ model: ScriptedProjectSharingScreenModel) -> ProjectDeletion {
        let models = ScriptedScreenModelFactory()
        models.projectSharing = { _ in model }
        return ProjectDeletion(MacSharedProjectDeletion(models: models) { [self] alert, _ in
            alerts.append(alert)
            return isConfirming
        })
    }

    private func deletion(_ state: ProjectSharingState) -> ProjectDeletion {
        deletion(ScriptedProjectSharingScreenModel(state: state))
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
