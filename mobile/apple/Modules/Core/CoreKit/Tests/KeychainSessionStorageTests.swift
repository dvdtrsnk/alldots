@testable import CoreKit
import XCTest

final class KeychainSessionStorageTests: XCTestCase {

    func testOnlyACopyOfTheAppWithABundleIdOfItsOwnKeepsASessionOfItsOwn() {
        let expected: [(String?, String)] = [
            ("cz.alldots.app", "cz.alldots.session"),
            (nil, "cz.alldots.session"),
            ("cz.alldots.application", "cz.alldots.session"),
            ("cz.alldots.app.dev.calendar", "cz.alldots.session.dev.calendar")
        ]
        for (bundle, service) in expected {
            XCTAssertEqual(KeychainSessionStorage.service(ofBundle: bundle), service, bundle ?? "no bundle id")
        }
    }
}
