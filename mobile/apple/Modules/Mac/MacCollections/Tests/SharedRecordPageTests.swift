import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

/// Health records shown in a shared project, the question before something of one's own goes into one, and the pages
/// ended sharings left at a person.
@MainActor
final class SharedRecordPageTests: XCTestCase {

    func testSomebodyElsesHealthRecordIsReadOnlyAndNotDeleted() async throws {
        let context = MacPageContext(
            destination: .item(id: "r", databaseKey: "healthRecords", spaceId: "s"), placement: .tab
        )
        var state = content()
        state.sharedRecord = SharedRecord(userId: "u", displayName: "Eva", mine: false, canRemove: true)
        let (host, _) = page(state, context: context)
        defer { host.close() }
        try await host.wait { host.identifiers().contains(MacCollectionsIdentifiers.sharedRecordLine) }
        XCTAssertFalse(context.commands.contains { $0.id == "item.delete" })
        XCTAssertEqual(state.header?.locked(true).readOnly, true)
        XCTAssertEqual(state.header?.locked(false).readOnly, false)
    }

    func testASessionOfARowAsksItsTakeOutAndStaysWhileItDoes() {
        var state = content()
        state.question = RecordTakeOut(projectName: "Cottage", others: false)
        let store = ItemStore(ScriptedItemScreenModel(state: state))
        let session = ItemSessions.Session(id: "r", store: store)
        XCTAssertTrue(session.isBusy)
    }

    func testTheAnswersToTheQuestions() async throws {
        var bring = content()
        bring.bring = BringQuestion(
            name: "Eva", kind: .person, hasNotes: true, companies: 1, files: 0, phase: .asking
        )
        var takeOut = content()
        takeOut.question = RecordTakeOut(projectName: "Cottage", others: true)
        let cases: [(state: ItemState, expected: [ItemAction])] = [
            (bring, [.confirmBring, .linkOnlyForMe, .dismissBring]),
            (takeOut, [.confirmTakeOut, .dismissTakeOut])
        ]
        for (state, expected) in cases {
            var sent: [ItemAction] = []
            for index in expected.indices {
                let (host, model) = page(state)
                try await host.wait { host.window.attachedSheet != nil }
                let buttons = host.buttons(in: host.window.attachedSheet)
                XCTAssertEqual(buttons.count, expected.count)
                if index < buttons.count { SharedPageHost.press(buttons[index]) }
                try await host.wait { model.actions.contains { expected.contains($0) } }
                sent += model.actions.filter { expected.contains($0) }
                host.close()
            }
            XCTAssertEqual(sent.count, expected.count)
            XCTAssertTrue(expected.allSatisfy(sent.contains), "\(sent)")
        }
    }

    func testAViewerIsOfferedNeitherNewNorAnUpload() {
        let cases: [(canCreate: Bool, readOnly: Bool, offered: Bool)] = [
            (true, false, true),
            (true, true, false),
            (false, false, false)
        ]
        for (can, readOnly, offered) in cases {
            var state = CollectionState(phase: .content)
            state.canCreate = can
            state.canUpload = can
            state.readOnly = readOnly
            XCTAssertEqual(state.offersNew, offered, "can \(can), read only \(readOnly)")
            XCTAssertEqual(state.offersUpload, offered, "can \(can), read only \(readOnly)")
        }
    }

    func testAPersonShowsTheReturnedPagesOnlyWhenThereAreSomeAndOpensOne() async throws {
        let row = MacCollectionsIdentifiers.returnedPagePrefix + "n"
        var state = content()
        state.returnedPages = [ReturnedPage(id: "n", title: "Notes", createdAt: "2026-12-20T10:00:00Z")]
        let (host, model) = page(state)
        defer { host.close() }
        try await host.wait { host.identifiers().contains(row) }
        host.buttons().filter { $0.accessibilityIdentifier?() == row }.forEach(SharedPageHost.press)
        XCTAssertTrue(model.actions.contains(.navigate(.openReturnedPage(id: "n"))))

        let (without, _) = page(content())
        defer { without.close() }
        try await without.wait { !without.identifiers().isEmpty }
        XCTAssertFalse(without.identifiers().contains(row))
    }

    // MARK: - Helpers
    private func content() -> ItemState {
        ItemState(
            phase: .content,
            header: ItemHeader(
                itemId: "r", databaseId: "db", databaseKey: "people", databaseName: "People", icon: nil,
                color: nil, title: "Eva"
            )
        )
    }

    private func page(_ state: ItemState, context: MacPageContext? = nil) -> (SharedPageHost, ScriptedItemScreenModel) {
        let model = ScriptedItemScreenModel(state: state)
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in model }
        let page = MacItemPage(
            itemId: "r", databaseKey: state.header?.databaseKey, spaceId: "s", models: models, sharing: models
        )
        return (SharedPageHost(page.environment(\.macPageContext, context)), model)
    }
}
