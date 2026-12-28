@testable import CoreKit
import XCTest

final class KeychainSessionStorageTests: XCTestCase {

    func testOnlyACopyOfTheAppWithABundleIdOfItsOwnKeepsASessionOfItsOwn() {
        let expected: [(String?, String)] = [
            ("app.alldots", "app.alldots.session"),
            (nil, "app.alldots.session"),
            ("com.example.alldots", "app.alldots.session"),
            ("app.alldots.dev.calendar", "app.alldots.session.dev.calendar")
        ]
        for (bundle, service) in expected {
            XCTAssertEqual(KeychainSessionStorage.service(ofBundle: bundle), service, bundle ?? "no bundle id")
        }
    }
}
