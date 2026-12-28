import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

@MainActor
final class SharedCollectionTests: XCTestCase {

    func testARootOfASharedProjectIsMarkedInEveryShapeAndNothingElse() async throws {
        let shapes: [CollectionLayout] = [.list, .gallery, .board]
        for shape in shapes {
            let host = page(state(layout: shape))
            try await host.wait { host.labels().contains { $0.contains("Cottage") } }
            XCTAssertTrue(host.isMarked("Cottage"), "\(shape)")
            XCTAssertFalse(host.isMarked("Roof"), "\(shape)")
            XCTAssertFalse(host.isMarked("Home"), "\(shape)")
            host.close()
        }
    }

    func testPillsAndCandidatesCarryTheMark() async throws {
        let host = SharedPageHost(VStack {
            TargetPill(target: FieldTarget(
                id: "c", databaseKey: "projects", title: "Cottage", color: nil, spaceId: "s", isShared: true
            ))
            TargetPill(target: FieldTarget(id: "h", databaseKey: "projects", title: "Home", color: nil))
        })
        defer { host.close() }
        try await host.wait { host.labels().contains { $0.contains("Home") } }
        XCTAssertTrue(host.isMarked("Cottage"))
        XCTAssertFalse(host.isMarked("Home"))
    }

    func testAProjectThatCouldNotBeReadIsNamedAndTheRowsStay() async throws {
        let host = page(state(layout: .list, unavailable: ["Garden"]))
        defer { host.close() }
        try await host.wait { host.identifiers().contains(MacCollectionsIdentifiers.unavailable) }
        XCTAssertTrue(host.labels().contains { $0.contains("Home") })
    }

    func testDeleteEmptiesACellOnlyWhereTheRowMayBeWritten() async throws {
        for isEditable in [true, false] {
            let option = FieldOption(key: "done", label: "Done", color: nil)
            let table = CollectionTable(
                titleKey: "name", titleName: "Name",
                columns: [CollectionColumn(propertyKey: "status", name: "Status", kind: .select, options: [option])],
                cells: ["c": ["status": CollectionCell(content: .choices([option]), isEditable: isEditable)]]
            )
            var shown = state(layout: .list)
            shown.table = table
            let model = ScriptedCollectionScreenModel(state: shown)
            let models = ScriptedScreenModelFactory()
            models.collection = { _ in model }
            let host = SharedPageHost(MacCollectionPage(
                target: .whole(databaseKey: "projects", databaseId: nil), models: models, sharing: models
            ).environment(\.screenModels, models))
            func list(in view: NSView?) -> NSTableView? {
                if let table = view as? NSTableView { return table }
                return view?.subviews.lazy.compactMap { list(in: $0) }.first
            }
            try await host.wait { list(in: host.window.contentView) != nil }
            let view = try XCTUnwrap(list(in: host.window.contentView))
            host.window.makeFirstResponder(view)
            // Down to the first row, right to the status, Delete.
            for (code, text) in [(125, "\u{F701}"), (124, "\u{F703}"), (51, "\u{7F}")] as [(UInt16, String)] {
                let event = try XCTUnwrap(NSEvent.keyEvent(
                    with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                    windowNumber: host.window.windowNumber, context: nil, characters: text,
                    charactersIgnoringModifiers: text, isARepeat: false, keyCode: code
                ))
                view.keyDown(with: event)
                try await Task.sleep(for: .milliseconds(50))
            }
            let wrote = model.actions.contains { $0 != .table(.show) }
            XCTAssertEqual(wrote, isEditable)
            host.close()
        }
    }

    func testNoNewHealthRecordIsOfferedInASharedProject() {
        for (key, spaceId, isOffered) in [("healthRecords", "s", false), ("healthRecords", nil, true),
                                          ("books", "s", true)] {
            let state = CollectionState(
                header: CollectionHeader(
                    databaseId: "db", key: key, name: key, icon: nil, color: nil, searchPlaceholder: nil
                ),
                canCreate: true
            )
            XCTAssertEqual(state.offersCreation(in: spaceId), isOffered, "\(key) \(spaceId ?? "-")")
        }
    }

    // MARK: - Helpers
    private func page(_ state: CollectionState) -> SharedPageHost {
        let models = ScriptedScreenModelFactory()
        models.collection = { _ in ScriptedCollectionScreenModel(state: state) }
        return SharedPageHost(MacCollectionPage(
            target: .whole(databaseKey: "projects", databaseId: nil), models: models, sharing: models
        ).environment(\.screenModels, models))
    }

    private func state(layout: CollectionLayout, unavailable: [String] = []) -> CollectionState {
        let rows = [
            CollectionRow(
                id: "c", title: "Cottage", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
                isShared: true
            ),
            CollectionRow(id: "r", title: "Roof", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s"),
            CollectionRow(id: "h", title: "Home", group: nil, date: nil, subtitle: [], fileType: nil)
        ]
        return CollectionState(
            phase: .content,
            header: CollectionHeader(
                databaseId: "db", key: "projects", name: "Projects", icon: nil, color: nil, searchPlaceholder: nil
            ),
            layouts: [.list, .gallery, .board],
            layout: layout,
            sections: [CollectionSection(kind: .option, key: "home", label: "Home area", color: nil, rows: rows)],
            table: CollectionTable(titleKey: "name", titleName: "Name", columns: [], cells: [:]),
            unavailableProjects: unavailable
        )
    }
}
