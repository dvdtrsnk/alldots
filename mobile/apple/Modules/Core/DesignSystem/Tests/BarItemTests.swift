import SwiftUI
import XCTest

@testable import DesignSystem

@MainActor
final class BarItemTests: XCTestCase {

    // MARK: - Signature
    func testListsThatDifferOnlyInTheirClosuresHaveTheSameSignature() {
        let first = BarItem.signature(of: [item(selected: true) {}])
        let second = BarItem.signature(of: [item(selected: true) { _ = 1 }])
        XCTAssertEqual(first, second)
    }

    func testAChangeTheBarShowsChangesTheSignature() {
        let base = BarItem.signature(of: [item(selected: false) {}])
        XCTAssertNotEqual(base, BarItem.signature(of: [item(selected: true) {}]))
        XCTAssertNotEqual(base, BarItem.signature(of: [BarItem.button(id: "a", label: "A", systemImage: "x") {}]))
        XCTAssertNotEqual(
            BarItem.signature(of: [BarItem.button(id: "a", label: "A", systemImage: "x") {}]),
            BarItem.signature(of: [BarItem.button(id: "a", label: "A", systemImage: "x", isEnabled: false) {}])
        )
    }

    func testAnEntrysAccessibilityLabelIsPartOfTheSignature() {
        func menu(_ label: String?) -> [BarItem] {
            let entry = BarMenuEntry.action("Home", id: "h", accessibilityLabel: label) {}
            return [.menu(id: "m", label: "M", systemImage: "x", entries: [entry])]
        }
        XCTAssertNotEqual(BarItem.signature(of: menu(nil)), BarItem.signature(of: menu("Home, Shared project")))
    }

    // MARK: - Handlers
    func testHandlersAreFoundByTheirPathFromTheItemDown() {
        var ran: [String] = []
        let items: [BarItem] = [
            .button(id: "search", label: "Search", systemImage: "magnifyingglass") { ran.append("search") },
            .menu(id: "more", label: "More", systemImage: "ellipsis", entries: [
                .action("Done", id: "done") { ran.append("done") },
                .group("Sort", inline: true, entries: [.action("Name", id: "name") { ran.append("name") }]),
            ]),
        ]

        let handlers = BarItem.handlers(of: items)

        XCTAssertEqual(Set(handlers.keys), ["search", "more/done", "more/Sort/name"])
        handlers["more/Sort/name"]?()
        handlers["search"]?()
        XCTAssertEqual(ran, ["name", "search"])
    }

    // MARK: - Helpers
    private func item(selected: Bool, _ run: @escaping @MainActor () -> Void) -> BarItem {
        .menu(id: "more", label: "More", systemImage: "ellipsis", entries: [
            .action("Done", isSelected: selected, action: run)
        ])
    }
}
