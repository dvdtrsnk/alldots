import XCTest

// MARK: - Entitlements
extension XCTestCase {

    /// The content of the app's entitlements file `name` (`Alldots.entitlements`). The test bundle carries the
    /// `Entitlements` folder as a resource: a sandboxed macOS test host that opens a file outside its bundle waits for
    /// a consent when the source tree is on an external volume, so a test does not read the source tree.
    func entitlements(_ name: String) throws -> [String: Any] {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: name, withExtension: nil, subdirectory: "Entitlements"),
            "The test bundle must carry Entitlements/\(name)"
        )
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
        return try XCTUnwrap(plist as? [String: Any])
    }
}
