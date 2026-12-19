import AccountFeature
import Foundation
import XCTest

@testable import Alldots

/// The signed shortcut files of App blocking in the app bundle.
final class AppBlockingShortcutFileTests: XCTestCase {

    func testBothShortcutsAreStagedUnderTheirNamesWithTheSignedBytes() throws {
        for kind in [AppBlockingShortcutKind.automatic, .manual] {
            let staged = try XCTUnwrap(AppBlockingShortcutFile.staged(kind), "\(kind)")
            XCTAssertEqual(staged.pathExtension, "shortcut")
            XCTAssertTrue(staged.lastPathComponent.hasPrefix("Alldots"), staged.lastPathComponent)
            XCTAssertEqual(try Data(contentsOf: staged).prefix(4), Data("AEA1".utf8), "\(kind) is signed")
        }
    }

    func testAShortcutThatIsNotInTheBundleStagesNothing() {
        XCTAssertNil(AppBlockingShortcutFile.staged(.manual, bundle: Bundle(for: Self.self)))
    }
}
