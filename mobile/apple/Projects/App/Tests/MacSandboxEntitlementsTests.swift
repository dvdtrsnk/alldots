import XCTest

/// The App Sandbox entitlements of the macOS app: every capability the app uses must be granted, since a sandboxed
/// process that lacks one fails at runtime and not at build time. The macOS app has a Debug file
/// (`Alldots.entitlements`) and a Release file (`Alldots-Release.entitlements`) that differ only in the claim of
/// alldots.app for its password-reset links and in Sign in with Apple: on macOS both need a provisioning profile, which
/// the ad hoc signed Debug build and its tests have not. The iOS app has both in every configuration.
final class MacSandboxEntitlementsTests: XCTestCase {

    // MARK: - Entitlements
    func testTheSandboxedMacAppMayOpenConnectionsToTheServer() throws {
        for file in Self.macFiles {
            XCTAssertEqual(try entitlements(file)["com.apple.security.network.client"] as? Bool, true, file)
        }
    }

    func testTheSandboxIsOnAndTheRecorderTheWakeGuardAndTheImportCanUseTheirResources() throws {
        for file in Self.macFiles {
            let granted = try entitlements(file)
            XCTAssertEqual(granted["com.apple.security.app-sandbox"] as? Bool, true, file)
            XCTAssertEqual(granted["com.apple.security.device.audio-input"] as? Bool, true, file)
            XCTAssertEqual(granted["com.apple.security.device.camera"] as? Bool, true, file)
            XCTAssertEqual(granted["com.apple.security.files.user-selected.read-only"] as? Bool, true, file)
        }
    }

    func testTheReleaseMacAppAndTheIOSAppClaimOnlyTheLinksOfAlldotsApp() throws {
        for file in ["Alldots-Release.entitlements", "Alldots-iOS.entitlements"] {
            let domains = try entitlements(file)[Self.associatedDomains] as? [String]
            XCTAssertEqual(domains, ["applinks:alldots.app"], file)
        }
    }

    func testTheReleaseMacAppAndTheIOSAppMaySignInWithApple() throws {
        for file in ["Alldots-Release.entitlements", "Alldots-iOS.entitlements"] {
            XCTAssertEqual(try entitlements(file)[Self.appleSignIn] as? [String], ["Default"], file)
        }
    }

    func testTheDebugMacAppClaimsNoDomainNorAppleSignInAndOtherwiseGrantsWhatTheReleaseAppGrants() throws {
        let debug = try entitlements("Alldots.entitlements")
        var release = try entitlements("Alldots-Release.entitlements")
        XCTAssertNil(debug[Self.associatedDomains])
        XCTAssertNil(debug[Self.appleSignIn])
        release[Self.associatedDomains] = nil
        release[Self.appleSignIn] = nil
        XCTAssertEqual(NSDictionary(dictionary: debug), NSDictionary(dictionary: release))
    }
}

// MARK: - Helpers
private extension MacSandboxEntitlementsTests {

    static let macFiles = ["Alldots.entitlements", "Alldots-Release.entitlements"]
    static let associatedDomains = "com.apple.developer.associated-domains"
    static let appleSignIn = "com.apple.developer.applesignin"

    func entitlements(_ name: String) throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Entitlements/\(name)")
        let data = try Data(contentsOf: file)
        let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
        return try XCTUnwrap(plist as? [String: Any])
    }
}
