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

    func testAListOfATenantThatIsNotFoundLeadsToAllProjects() async throws {
        for (spaceId, expected) in [("s", [RecordingMacNavigator.Call.open(.allProjects, .current)]), (nil, [])] {
            let model = ScriptedCollectionScreenModel(state: CollectionState(phase: .error, failure: .notFound))
            let models = ScriptedScreenModelFactory()
            models.collection = { _ in model }
            let recording = RecordingMacNavigator()
            let host = SharedPageHost(MacCollectionPage(
                target: .whole(databaseKey: "books", databaseId: "db"), spaceId: spaceId, models: models,
                sharing: models
            ).environment(\.macNavigator, recording.navigator))
            try await host.wait { !host.buttons().isEmpty }
            host.buttons().forEach(SharedPageHost.press)
            XCTAssertEqual(recording.calls, expected, spaceId ?? "-")
            XCTAssertEqual(model.actions.contains(.retry), spaceId == nil)
            host.close()
        }
    }

    // MARK: - Opening
    func testAnItemTheSharedLayerOpensWithoutATenantIsThePersonsOwn() async throws {
        let model = ScriptedCollectionScreenModel(
            state: CollectionState(phase: .content),
            effects: [.openItem(itemId: "own", databaseKey: "healthRecords", spaceId: nil)]
        )
        let models = ScriptedScreenModelFactory()
        models.collection = { _ in model }
        let recording = RecordingMacNavigator()
        let host = SharedPageHost(MacCollectionPage(
            target: .whole(databaseKey: "healthRecords", databaseId: "db"), spaceId: "s", models: models,
            sharing: models
        ).environment(\.macNavigator, recording.navigator))
        defer { host.close() }
        try await Task.sleep(for: .milliseconds(100))
        // Nothing was made by this page, so nothing is opened for it.
        XCTAssertEqual(recording.calls, [])
    }

    func testARowOfTheHealthRecordsOfASharedProjectOpensWhatTheSharedLayerAnswers() async throws {
        let rows = [CollectionRow(id: "copy", title: "Checkup", group: nil, date: nil, subtitle: [], fileType: nil)]
        let model = ScriptedCollectionScreenModel(state: CollectionState(
            phase: .content,
            header: CollectionHeader(
                databaseId: "db", key: "healthRecords", name: "Records", icon: nil, color: nil, searchPlaceholder: nil
            ),
            layouts: [.gallery],
            layout: .gallery,
            sections: [CollectionSection(kind: .option, key: "all", label: "All", color: nil, rows: rows)],
            table: CollectionTable(titleKey: "name", titleName: "Name", columns: [], cells: [:])
        ))
        let models = ScriptedScreenModelFactory()
        models.collection = { _ in model }
        let recording = RecordingMacNavigator()
        let host = SharedPageHost(MacCollectionPage(
            target: .whole(databaseKey: "healthRecords", databaseId: "db"), spaceId: "s", models: models,
            sharing: models
        ).environment(\.macNavigator, recording.navigator))
        defer { host.close() }
        func tile() -> AnyObject? {
            host.buttons().first { $0.accessibilityLabel?()?.contains("Checkup") == true }
        }
        try await host.wait { tile() != nil }
        tile().map(SharedPageHost.press)
        tile().map(SharedPageHost.press)
        try await host.wait { model.actions.filter { $0 == .openItem(id: "copy") }.count == 2 }
        XCTAssertEqual(recording.calls, [])
        model.emit(.openItem(itemId: "own", databaseKey: "healthRecords", spaceId: nil))
        model.emit(.openItem(itemId: "own", databaseKey: "healthRecords", spaceId: nil))
        try await host.wait { recording.calls.count == 2 }
        let original = MacDestination.item(id: "own", databaseKey: "healthRecords", spaceId: nil)
        let opened = RecordingMacNavigator.Call.open(original, original.naturalDisposition)
        XCTAssertEqual(recording.calls, [opened, opened])
    }

    // MARK: - Question before a move
    func testBothAnswersOfTheQuestionAreSentAlsoForACellOfATableAndNoneOverAnotherAlert() async throws {
        let offer = ItemMoveOffer(
            itemId: "p", title: "Cottage", projectId: "q", projectTitle: "Home", audience: .othersSee, contents: nil
        )
        for isConfirmed in [true, false] {
            let item = ScriptedItemScreenModel(state: ItemState(phase: .content, move: ItemMoveView(offer: offer)))
            let store = ItemStore(item)
            try await answer(Color.clear.itemAlerts(store), isConfirmed: isConfirmed)
            XCTAssertEqual(item.actions, [isConfirmed ? .confirmMove : .dismissMove])

            var sent: [CollectionAction] = []
            try await answer(alerts(offer, deletion: nil) { sent.append($0) }, isConfirmed: isConfirmed)
            XCTAssertEqual(sent, [isConfirmed ? .confirmMove : .dismissMove])
        }
        var sent: [CollectionAction] = []
        try await answer(alerts(offer, deletion: PendingDeletion(ids: ["a", "b"])) { sent.append($0) },
                         isConfirmed: false)
        XCTAssertEqual(sent, [], "The question of the deletion is answered, not the one of the move")
    }

    private func alerts(
        _ offer: ItemMoveOffer, deletion: PendingDeletion?, send: @escaping (CollectionAction) -> Void
    ) -> some View {
        Color.clear.modifier(CollectionAlerts(
            state: CollectionState(phase: .content, move: ItemMoveView(offer: offer)),
            deletion: .constant(deletion), uploads: UploadQueue(), send: send
        ))
    }

    /// Presses the button of the alert `content` shows that says yes, or the one of Escape.
    private func answer(_ content: some View, isConfirmed: Bool) async throws {
        let host = SharedPageHost(content.frame(width: 400, height: 300))
        defer { host.close() }
        try await host.wait { host.window.attachedSheet != nil }
        func views(in view: NSView?) -> [NSView] {
            guard let view else { return [] }
            return [view] + view.subviews.flatMap { views(in: $0) }
        }
        let buttons = views(in: host.window.attachedSheet?.contentView).compactMap { $0 as? NSButton }
            .filter { $0.action != nil }
        try XCTUnwrap(buttons.first { ($0.keyEquivalent == "\u{1b}") != isConfirmed }).performClick(nil)
        try await Task.sleep(for: .milliseconds(100))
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

    func testAReadOnlyPageEditsOnlyWhatTheSharedStateCallsEditable() async throws {
        let inherited = ValueOrigin(
            kind: .inherited, sources: [OriginSource(itemId: nil, databaseKey: nil, title: "Home")], brokenBy: nil
        )
        let fields = [("locked", false, inherited), ("own", true, nil)].map { key, editable, origin in
            FieldView(
                propertyKey: key, name: key, kind: .text, content: .text("a"), options: [], editable: editable,
                origin: origin
            )
        }
        var state = content(readOnly: true, isShared: true)
        state.fields = fields
        let (host, _) = page(state, spaceId: "s")
        defer { host.close() }
        let locked = MacCollectionsIdentifiers.valuePrefix + "locked"
        let own = MacCollectionsIdentifiers.valuePrefix + "own"
        try await host.wait { host.identifiers().isSuperset(of: [locked, own]) }
        XCTAssertFalse(host.identifiers().contains(MacCollectionsIdentifiers.originPrefix + "locked"))
        let title = host.nodes().first { $0.accessibilityIdentifier?() == MacCollectionsIdentifiers.itemTitle }
        XCTAssertEqual(title?.accessibilityRole?(), .staticText)
        // It only filters what the page shows.
        let filter = host.nodes().first {
            $0.accessibilityIdentifier?() == MacCollectionsIdentifiers.onlyThisProject
        }
        XCTAssertEqual(filter?.isAccessibilityEnabled?(), true)
        for node in host.nodes() where [locked, own].contains(node.accessibilityIdentifier?() ?? "") {
            SharedPageHost.press(node)
        }
        // The editor takes the place of the value.
        try await host.wait { !host.identifiers().contains(own) }
        XCTAssertTrue(host.identifiers().contains(locked))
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
