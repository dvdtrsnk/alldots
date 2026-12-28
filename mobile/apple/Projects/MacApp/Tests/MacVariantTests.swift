import CoreKit
import XCTest

/// What the app under test says it is: the tests run in the production variant, which the project is generated in when
/// no variant is chosen, and the app reads both keys from its Info.plist.
final class MacVariantTests: XCTestCase {

    func testTheAppCarriesTheVariantAndSignsInToProduction() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)
        XCTAssertEqual(info["AlldotsVariant"] as? String, "prod")
        XCTAssertEqual(info["AlldotsDefaultServerEnvironment"] as? String, "")
        XCTAssertEqual(Bundle.main.bundleIdentifier, "app.alldots")
        XCTAssertEqual(info["CFBundleDisplayName"] as? String, "Alldots")
        XCTAssertEqual(BuildVariant.current, .prod)
    }
}
