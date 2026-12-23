import XCTest

// MARK: - Entitlements
extension XCTestCase {

    /// The content of the app's entitlements file `name` (`Alldots-iOS.entitlements`). The test bundle carries
    /// the `Entitlements` folder as a resource, so a test does not read the source tree.
    func entitlements(_ name: String) throws -> [String: Any] {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: name, withExtension: nil, subdirectory: "Entitlements"),
            "The test bundle must carry Entitlements/\(name)"
        )
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
        return try XCTUnwrap(plist as? [String: Any])
    }
}
