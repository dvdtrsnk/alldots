import XCTest

/// The entitlements of the Mac app: a sandboxed process that lacks a capability it uses fails at runtime and not at
/// build time. The Release file adds to the Debug one only the claim of alldots.app for its password-reset links and
/// Sign in with Apple, which need a provisioning profile that the ad hoc signed Debug build has not.
final class MacEntitlementsTests: XCTestCase {

    private static let files = ["AlldotsMac.entitlements", "AlldotsMac-Release.entitlements"]
    private static let capabilities = [
        "com.apple.security.app-sandbox",
        "com.apple.security.network.client",
        "com.apple.security.device.audio-input",
        "com.apple.security.files.user-selected.read-write"
    ]

    func testTheSandboxIsOnWithEveryCapabilityTheAppUses() throws {
        for file in Self.files {
            let granted = try entitlements(file)
            for capability in Self.capabilities {
                XCTAssertEqual(granted[capability] as? Bool, true, "\(file) \(capability)")
            }
            XCTAssertNil(granted["com.apple.security.device.camera"], "\(file): no page of the Mac app uses a camera")
        }
    }

    func testOnlyTheReleaseAppClaimsAlldotsAppAndSignInWithApple() throws {
        let debug = try entitlements(Self.files[0])
        var release = try entitlements(Self.files[1])
        let domains = release.removeValue(forKey: "com.apple.developer.associated-domains") as? [String]
        XCTAssertEqual(domains, ["applinks:alldots.app"])
        XCTAssertEqual(release.removeValue(forKey: "com.apple.developer.applesignin") as? [String], ["Default"])
        XCTAssertEqual(NSDictionary(dictionary: debug), NSDictionary(dictionary: release))
    }

    /// The test bundle carries the `Entitlements` folder: a sandboxed test host that opens a file outside its bundle
    /// waits for a consent when the source tree is on an external volume.
    private func entitlements(_ name: String) throws -> [String: Any] {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: name, withExtension: nil, subdirectory: "Entitlements"), name
        )
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
        return try XCTUnwrap(plist as? [String: Any])
    }
}
