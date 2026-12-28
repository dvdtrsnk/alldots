import CoreKit
import XCTest

@testable import Alldots

/// Which builds show the debug menu: the dev build always, the production build after seven taps of the version label.
final class DebugMenuAccessTests: XCTestCase {

    // MARK: - Variant
    func testOnlyAnInfoPlistThatNamesDevIsTheDevBuild() {
        XCTAssertEqual(BuildVariant(infoDictionary: ["AlldotsVariant": "dev"]), .dev)
        XCTAssertEqual(BuildVariant(infoDictionary: ["AlldotsVariant": "prod"]), .prod)
        XCTAssertEqual(BuildVariant(infoDictionary: [:]), .prod)
        XCTAssertEqual(BuildVariant(infoDictionary: nil), .prod)
    }

    // MARK: - Access
    @MainActor
    func testTheDevBuildShowsTheMenuWithoutTaps() throws {
        let defaults = try makeDefaults()
        XCTAssertTrue(DebugMenuAccess(variant: .dev, preview: nil, defaults: defaults).isAvailable)
    }

    @MainActor
    func testAPreviewBuildShowsTheMenuWithoutTaps() throws {
        let defaults = try makeDefaults()
        let preview = PreviewConfiguration(
            serverURL: "https://preview.example", label: "T1", iteration: 1, email: "a@b.cz", password: "x"
        )
        XCTAssertTrue(DebugMenuAccess(variant: .prod, preview: preview, defaults: defaults).isAvailable)
    }

    @MainActor
    func testTheProductionBuildHidesTheMenuUntilTheSeventhTap() throws {
        let defaults = try makeDefaults()
        let access = DebugMenuAccess(variant: .prod, preview: nil, defaults: defaults)
        XCTAssertFalse(access.isAvailable)
        for _ in 1..<DebugMenuAccess.tapsToUnlock { access.registerVersionTap() }
        XCTAssertFalse(access.isAvailable, "Six taps must not unlock the menu")
        access.registerVersionTap()
        XCTAssertTrue(access.isAvailable)
    }

    @MainActor
    func testTheUnlockOutlivesARestart() throws {
        let defaults = try makeDefaults()
        let access = DebugMenuAccess(variant: .prod, preview: nil, defaults: defaults)
        for _ in 0..<DebugMenuAccess.tapsToUnlock { access.registerVersionTap() }
        XCTAssertTrue(DebugMenuAccess(variant: .prod, preview: nil, defaults: defaults).isAvailable)
    }
}

// MARK: - Helpers
private extension DebugMenuAccessTests {

    func makeDefaults() throws -> UserDefaults {
        let suite = "DebugMenuAccessTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: suite) }
        return defaults
    }
}
