@testable import AlldotsMac
import XCTest

@MainActor
final class MacPasswordResetTests: XCTestCase {

    func testANewPasswordGoesToTheServerOfTheLinkUnlessADebugBuildNamesAnother() throws {
        let address = try XCTUnwrap(URL(string: "https://alldots.app/?page=password-reset#token=abc"))
        let link = try XCTUnwrap(PasswordResetLink(url: address))
        XCTAssertEqual(MacAppComposition.resetServer(of: link), "https://alldots.app")
        UserDefaults.standard.set("http://127.0.0.1:4100", forKey: "AlldotsDebugResetServer")
        defer { UserDefaults.standard.removeObject(forKey: "AlldotsDebugResetServer") }
        XCTAssertEqual(MacAppComposition.resetServer(of: link), "http://127.0.0.1:4100")
    }
}
