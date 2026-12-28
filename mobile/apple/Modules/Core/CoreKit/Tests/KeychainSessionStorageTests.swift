@testable import CoreKit
import XCTest

final class KeychainSessionStorageTests: XCTestCase {

    func testOnlyACopyOfTheAppWithABundleIdOfItsOwnKeepsASessionOfItsOwn() {
        let expected: [(String?, String)] = [
            ("app.alldots", "cz.alldots.session"),
            (nil, "cz.alldots.session"),
            ("app.alldotsapplication", "cz.alldots.session"),
            ("app.alldots.dev", "cz.alldots.session.dev"),
            ("app.alldots.dev.calendar", "cz.alldots.session.dev.calendar")
        ]
        for (bundle, service) in expected {
            XCTAssertEqual(KeychainSessionStorage.service(ofBundle: bundle), service, bundle ?? "no bundle id")
        }
    }
}
