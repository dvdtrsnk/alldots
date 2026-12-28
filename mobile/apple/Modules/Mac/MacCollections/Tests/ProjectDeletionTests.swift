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

    func testSeveralProjectsAreSortedIntoWhatGoesAndWhatStaysByName() {
        let rows = [("a", false, false), ("b", false, false), ("c", true, false), ("d", false, true), ("e", true, true)]
            .map { id, isShared, readOnly in
                CollectionRow(
                    id: id, title: id == "e" ? "" : id.uppercased(), group: nil, date: nil, subtitle: [],
                    fileType: nil, isShared: isShared, readOnly: readOnly
                )
            }
        let mixed = PendingDeletion(ids: ["a", "b", "c", "gone"], rows: rows)
        XCTAssertEqual(mixed.ids, ["a", "b", "gone"])
        XCTAssertEqual(mixed.shared, ["C"])
        XCTAssertEqual(mixed.readOnly, [])
        XCTAssertTrue(mixed.message.contains("C"))
        let none = PendingDeletion(ids: ["c", "d", "e"], rows: rows)
        XCTAssertEqual(none.ids, [])
        XCTAssertEqual(none.shared.count, 2)
        XCTAssertEqual(none.readOnly, ["D"])
        XCTAssertEqual(PendingDeletion(ids: ["a", "d"], rows: rows).ids, ["a"])
    }

    func testTheQuestionSendsOnlyWhatGoesAndNothingWhenRefused() async throws {
        for (isConfirmed, expected) in [(true, [CollectionAction.table(.delete(itemIds: ["a", "b"]))]), (false, [])] {
            var sent: [CollectionAction] = []
            let window = shown(AskedDeletion(deletion: PendingDeletion(ids: ["a", "b"], shared: ["C"])) {
                sent.append($0)
            }, in: MacPageContext(destination: .allProjects, placement: .tab))
            try await wait { window.attachedSheet != nil }
            let buttons = views(in: window.attachedSheet?.contentView).compactMap { $0 as? NSButton }
            try XCTUnwrap(buttons.first { $0.hasDestructiveAction == isConfirmed && $0.action != nil })
                .performClick(nil)
            try await wait { window.attachedSheet == nil }
            XCTAssertEqual(sent, expected)
            window.contentView = nil
            window.close()
        }
    }

    private func views(in view: NSView?) -> [NSView] {
        guard let view else { return [] }
        return [view] + view.subviews.flatMap { views(in: $0) }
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

private struct AskedDeletion: View {

    @State var deletion: PendingDeletion?
    let send: (CollectionAction) -> Void
    @StateObject private var uploads = UploadQueue()

    var body: some View {
        Color.clear
            .frame(width: 400, height: 300)
            .modifier(CollectionAlerts(
                state: CollectionState(phase: .content), deletion: $deletion, uploads: uploads, send: send
            ))
    }
}
