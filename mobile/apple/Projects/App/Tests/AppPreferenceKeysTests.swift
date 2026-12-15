import CoreKit
import DesignSystem
import XCTest

/// The keys the shared layer copies the preferences to and from are the ones the screens read through `@AppStorage`.
final class AppPreferenceKeysTests: XCTestCase {

    func testTheAppearanceScreenReadsTheKeyTheSharedLayerWrites() {
        XCTAssertEqual(AppAppearanceKeys.colorScheme, AppPreferenceKeys.colorScheme)
    }
}
