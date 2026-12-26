import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// What the sidebar shows of shared projects.
@MainActor
final class MacSharedSidebarTests: MacShellViewTestCase {

    func testASharedProjectIsMarkedInTheTreeAndAmongThePinnedAndItsSubprojectIsNot() async throws {
        _ = try await show { models in
            models.collection = { [unowned self] _ in ScriptedCollectionScreenModel(state: projects()) }
            models.overview = {
                ScriptedOverviewScreenModel(state: .content(OverviewContent(habitCount: 0, projects: [
                    OverviewProject(
                        id: "shared", name: "Cottage", color: nil, status: nil, spaceId: "s", isShared: true
                    )
                ])))
            }
        }
        shell?.preferences.expand("shared")
        try await settle()

        let tree = try label(MacShellIdentifiers.projectPrefix + "shared")
        let pinned = try label(MacShellIdentifiers.projectPrefix + "pinned.shared")
        let below = try label(MacShellIdentifiers.projectPrefix + "below")
        let own = try label(MacShellIdentifiers.projectPrefix + "own")
        XCTAssertNotEqual(tree, "Cottage")
        XCTAssertNotEqual(pinned, "Cottage")
        XCTAssertEqual(below, "Garden")
        XCTAssertEqual(own, "Home")
    }

    func testSharedProjectsThatCouldNotBeReadAreNamed() async throws {
        _ = try await show { models in
            models.collection = { [unowned self] _ in
                ScriptedCollectionScreenModel(state: projects(unavailable: ["Attic", "Barn"]))
            }
        }
        try await wait { nodes().contains { identifier($0) == MacShellIdentifiers.unavailableProjects } }
    }

    func testTheChoiceOfAParentMarksTheRootOfASharedProject() async throws {
        let picker = MovePicker(
            projectId: "own", title: "Home", search: "",
            candidates: [
                MoveCandidate(id: "shared", title: "Cottage", path: ["Cottage"], spaceId: "s", isShared: true),
                MoveCandidate(id: "plain", title: "Office", path: ["Office"])
            ]
        )
        let host = NSHostingView(rootView: MacMoveProjectView(picker: picker, send: { _ in }, close: {}))
        window.contentView = host
        window.orderFrontRegardless()
        try await settle()

        let labels = nodes().compactMap { $0.accessibilityLabel?() }
        XCTAssertTrue(labels.contains { $0.contains("Cottage") && $0 != "Cottage" }, "\(labels)")
        XCTAssertFalse(labels.contains { $0.contains("Office") && $0 != "Office" }, "\(labels)")
    }

    // MARK: - Values
    private func projects(unavailable: [String] = []) -> CollectionState {
        let tree = [
            row("shared", "Cottage", 0, spaceId: "s", isShared: true),
            row("below", "Garden", 1, spaceId: "s"),
            row("own", "Home", 0)
        ]
        return CollectionState(
            phase: .content,
            sections: [
                CollectionSection(
                    kind: .option, key: "home", label: "home", color: nil, rows: tree.map(\.row), tree: tree
                )
            ],
            unavailableProjects: unavailable
        )
    }

    private func row(
        _ id: String, _ title: String, _ depth: Int, spaceId: String? = nil, isShared: Bool = false
    ) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(
                id: id, title: title, group: nil, date: nil, subtitle: [], fileType: nil, spaceId: spaceId,
                isShared: isShared
            ),
            depth: depth, childCount: depth == 0 && spaceId != nil ? 1 : 0, expanded: true, dimmed: false,
            hasParent: depth > 0
        )
    }

    // MARK: - Reading
    private func nodes() -> [AnyObject] {
        func nodes(of element: AnyObject) -> [AnyObject] {
            [element] + (element.accessibilityChildren?() ?? []).flatMap { nodes(of: $0 as AnyObject) }
        }
        return window.contentView.map { nodes(of: $0) } ?? []
    }

    private func identifier(_ node: AnyObject) -> String? { node.accessibilityIdentifier?() }

    private func label(_ identifier: String) throws -> String? {
        let node = try XCTUnwrap(nodes().first { self.identifier($0) == identifier }, identifier)
        return node.accessibilityLabel?()
    }
}
