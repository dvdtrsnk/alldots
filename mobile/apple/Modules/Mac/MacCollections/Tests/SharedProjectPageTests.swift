import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

@MainActor
final class SharedProjectPageTests: XCTestCase {

    // MARK: - Not there
    func testAnItemOfATenantThatIsNotFoundLeadsToAllProjects() async throws {
        let recording = RecordingMacNavigator()
        let (host, _) = page(ItemState(phase: .error, failure: .notFound), spaceId: "s", recording: recording)
        defer { host.close() }
        try await host.wait { !host.buttons().isEmpty }
        host.buttons().forEach(SharedPageHost.press)
        XCTAssertEqual(recording.calls, [.open(.allProjects, .current)])
    }

    func testEveryOtherFailureIsTheUsualOneWithItsRetry() async throws {
        let cases: [(String?, FailureKind)] = [(nil, .notFound), ("s", .unavailable)]
        for (spaceId, failure) in cases {
            let recording = RecordingMacNavigator()
            let (host, model) = page(
                ItemState(phase: .error, failure: failure), spaceId: spaceId, recording: recording
            )
            try await host.wait { !host.buttons().isEmpty }
            host.buttons().forEach(SharedPageHost.press)
            XCTAssertTrue(model.actions.contains(.retry), "\(spaceId ?? "-") \(failure)")
            XCTAssertEqual(recording.calls, [])
            host.close()
        }
    }

    // MARK: - Menu
    func testTheMenuOfAProjectOffersWhatItsTenantAndRoleAllow() async throws {
        let agent = { (spaceId: String?) in
            RecordingMacNavigator.Call.open(.projectAgent(projectId: "p", spaceId: spaceId), .current)
        }
        let made = { (spaceId: String?) -> [RecordingMacNavigator.Call] in
            [.create(.project(parentId: "p", spaceId: spaceId)), .create(.task(projectId: "p"))]
        }
        let signals = RecordingMacNavigator.Call.open(.projectMailSignals(projectId: "p"), .current)
        let share = RecordingMacNavigator.Call.showSharing(projectId: "p")
        let cases: [(String?, Bool, [RecordingMacNavigator.Call])] = [
            (nil, false, [share] + made(nil) + [signals, agent(nil)]),
            ("s", false, [share] + made("s") + [agent("s")]),
            ("s", true, [share, agent("s")])
        ]
        for (spaceId, isReadOnly, expected) in cases {
            let recording = RecordingMacNavigator()
            let host = SharedPageHost(VStack {
                ProjectMenu(projectId: "p", spaceId: spaceId, isReadOnly: isReadOnly, navigator: recording.navigator)
            })
            try await host.wait { host.buttons().count >= expected.count }
            host.buttons().forEach(SharedPageHost.press)
            XCTAssertEqual(recording.calls, expected, "\(spaceId ?? "-") \(isReadOnly)")
            host.close()
        }
    }

    // MARK: - Page
    func testAReadOnlyPageOffersNoNewSubprojectAndDeletesOnlyByLeavingTheRoot() async throws {
        let cases: [(readOnly: Bool, isShared: Bool, adds: Bool, deletes: Bool)] = [
            (false, false, true, true),
            (true, true, false, true),
            (true, false, false, false)
        ]
        for (readOnly, isShared, adds, deletes) in cases {
            let context = MacPageContext(
                destination: .item(id: "p", databaseKey: "projects", spaceId: "s"), placement: .tab
            )
            let (host, _) = page(content(readOnly: readOnly, isShared: isShared), spaceId: "s", context: context)
            let section = MacCollectionsIdentifiers.subprojects
            try await host.wait { host.identifiers().contains(section) }
            XCTAssertEqual(host.identifiers().contains(MacCollectionsIdentifiers.subprojectAdd), adds)
            XCTAssertEqual(context.commands.contains { $0.id == "item.delete" }, deletes)
            XCTAssertEqual(context.subject?.spaceId, "s")
            host.close()
        }
    }

    func testTheMailCollectionIsOnAProjectForEveryMember() async throws {
        let threads = MacCollectionsIdentifiers.relatedPrefix + "threads"
        for (spaceId, isReadOnly) in [(nil, false), ("s", false), ("s", true)] {
            let (host, _) = page(content(readOnly: isReadOnly), spaceId: spaceId)
            let books = MacCollectionsIdentifiers.relatedPrefix + "books"
            try await host.wait { host.identifiers().contains(books) }
            XCTAssertTrue(host.identifiers().contains(threads), "\(spaceId ?? "-") \(isReadOnly)")
            host.close()
        }
    }

    // MARK: - Helpers
    private func content(readOnly: Bool = false, isShared: Bool = false) -> ItemState {
        ItemState(
            phase: .content,
            header: ItemHeader(
                itemId: "p", databaseId: "db", databaseKey: "projects", databaseName: "Projects", icon: nil,
                color: nil, title: "Cottage", readOnly: readOnly, isShared: isShared
            ),
            related: ["books", "threads"].map {
                RelatedView(databaseId: $0, databaseKey: $0, name: $0, icon: nil, color: nil, count: 1)
            },
            project: ProjectView(
                parent: nil, subprojects: [], includeSubprojects: true, closeOffer: nil, closing: false
            )
        )
    }

    private func page(
        _ state: ItemState, spaceId: String?, recording: RecordingMacNavigator = RecordingMacNavigator(),
        context: MacPageContext? = nil
    ) -> (SharedPageHost, ScriptedItemScreenModel) {
        let model = ScriptedItemScreenModel(state: state)
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in model }
        let page = MacItemPage(
            itemId: "p", databaseKey: "projects", spaceId: spaceId, models: models, sharing: models
        )
        return (
            SharedPageHost(page
                .environment(\.macNavigator, recording.navigator)
                .environment(\.macPageContext, context)),
            model
        )
    }
}
