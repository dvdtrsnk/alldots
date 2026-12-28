import XCTest

/// The entitlements of the iPhone and iPad app.
final class AppEntitlementsTests: XCTestCase {

    func testTheAppClaimsOnlyTheLinksOfAlldotsAppAndMaySignInWithApple() throws {
        let granted = try entitlements("Alldots-iOS.entitlements")
        XCTAssertEqual(granted["com.apple.developer.associated-domains"] as? [String], ["applinks:alldots.app"])
        XCTAssertEqual(granted["com.apple.developer.applesignin"] as? [String], ["Default"])
    }
}
