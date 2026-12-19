import XCTest

@testable import CoreKit

#if DEBUG
final class UITestLaunchTests: XCTestCase {

    // MARK: - Fixtures
    private func environment(
        url: String? = "http://127.0.0.1:4311",
        email: String? = "ui-test@alldots.test",
        password: String? = "secret"
    ) -> [String: String] {
        var values: [String: String] = [:]
        values["ALLDOTS_UI_TEST_SERVER_URL"] = url
        values["ALLDOTS_UI_TEST_EMAIL"] = email
        values["ALLDOTS_UI_TEST_PASSWORD"] = password
        return values
    }

    // MARK: - Server
    func testALoopbackServerWithItsSignInIsUsedAndEndsTheStoredSession() throws {
        let launch = UITestLaunch(environment: environment())

        let server = try XCTUnwrap(launch.server)
        XCTAssertEqual(server.serverURL, "http://127.0.0.1:4311")
        XCTAssertEqual(server.email, "ui-test@alldots.test")
        XCTAssertEqual(server.password, "secret")
        XCTAssertEqual(server.stamp, "ui-test-4311")
        XCTAssertTrue(launch.endsStoredSession)
        XCTAssertFalse(launch.usesMemoryStore)
    }

    func testLocalhostAndATrailingSlashAreAccepted() throws {
        for url in ["http://localhost:4311", "http://localhost:4311/"] {
            let server = try XCTUnwrap(UITestLaunch(environment: environment(url: url)).server, url)
            XCTAssertEqual(server.serverURL, "http://localhost:4311", url)
        }
    }

    func testAnAddressThatIsNotPlainHttpToTheLoopbackWithAPortLeavesTheAppOnItsStoredChoice() {
        let addresses = [
            "https://127.0.0.1:4311",
            "http://example.com:4311",
            "http://192.168.1.2:4311",
            "http://127.0.0.1",
            "http://127.0.0.1:4311/api",
            "http://user:pass@127.0.0.1:4311",
            "http://127.0.0.1:4311?x=1",
            "http://127.0.0.1.example.com:4311",
            "127.0.0.1:4311",
            ""
        ]
        for url in addresses {
            XCTAssertEqual(UITestLaunch(environment: environment(url: url)), .empty, url)
        }
    }

    func testAMissingValueLeavesTheAppOnItsStoredChoice() {
        XCTAssertEqual(UITestLaunch(environment: environment(url: nil)), .empty)
        XCTAssertEqual(UITestLaunch(environment: environment(email: nil)), .empty)
        XCTAssertEqual(UITestLaunch(environment: environment(email: "")), .empty)
        XCTAssertEqual(UITestLaunch(environment: environment(password: nil)), .empty)
        XCTAssertEqual(UITestLaunch(environment: environment(password: "")), .empty)
    }

    // MARK: - Other keys
    func testTheSignedOutKeyEndsTheStoredSessionWithoutAServer() {
        let launch = UITestLaunch(environment: ["ALLDOTS_UI_TEST_SIGNED_OUT": "1"])

        XCTAssertNil(launch.server)
        XCTAssertTrue(launch.endsStoredSession)
        XCTAssertFalse(launch.usesMemoryStore)
    }

    func testTheUnitTestHostKeyChoosesTheMemoryStore() {
        let launch = UITestLaunch(environment: ["ALLDOTS_UNIT_TEST_HOST": "1"])

        XCTAssertTrue(launch.usesMemoryStore)
        XCTAssertFalse(launch.endsStoredSession)
        XCTAssertNil(launch.server)
    }

    func testAnyOtherValueOfAFlagKeyAsksForNothing() {
        XCTAssertEqual(
            UITestLaunch(environment: ["ALLDOTS_UI_TEST_SIGNED_OUT": "0", "ALLDOTS_UNIT_TEST_HOST": "true"]),
            .empty
        )
        XCTAssertEqual(UITestLaunch(environment: [:]), .empty)
    }
}
#endif
