import CoreKit
@testable import MacKit
import XCTest

@MainActor
final class MacProjectColorsTests: XCTestCase {

    private let colors = MacProjectColors()

    func testAProjectHasItsOwnColorOnceItWasSeenAndGrayWhenItHasNone() {
        XCTAssertNil(colors.icon(of: "a"))
        colors.remember(["a": "#007AFF", "b": nil])
        XCTAssertEqual(colors.icon(for: .project(id: "a")), .project(color: "#007AFF"))
        XCTAssertEqual(colors.icon(for: .project(id: "b")), .project(color: nil))
        colors.remember(["a": "#FF9500"])
        XCTAssertEqual(colors.icon(of: "a"), .project(color: "#FF9500"))
        XCTAssertEqual(colors.icon(of: "b"), .project(color: nil))
    }

    func testOnlyAProjectIsLookedUp() {
        colors.remember(["a": "#007AFF"])
        XCTAssertNil(colors.icon(for: .collectionItem(id: "a", databaseKey: "files")))
        XCTAssertNil(colors.icon(for: .allProjects))
        XCTAssertNil(colors.icon(for: nil))
    }

    func testATabShowsTheColorBeforeItsPageHasToldIt() {
        MacProjectColors.shared.remember(["tab": "#34C759"])
        addTeardownBlock { @MainActor in MacProjectColors.shared.forget() }
        let context = MacPageContext(destination: .project(id: "tab"), placement: .tab)
        XCTAssertEqual(context.displayIcon, .project(color: "#34C759"))
    }
}
