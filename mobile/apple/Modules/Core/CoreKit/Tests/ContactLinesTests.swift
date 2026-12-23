import XCTest

@testable import CoreKit

/// The shared rule of a person's addresses and numbers, as Swift reads it.
final class ContactLinesTests: XCTestCase {

    func testAddressesAreSplitByCommasTooAndOtherPropertiesHoldNone() {
        XCTAssertEqual(ContactLines.read(propertyKey: "emails", text: "a@b.cz, c@d.cz\n"), ["a@b.cz", "c@d.cz"])
        XCTAssertEqual(ContactLines.read(propertyKey: "phones", text: "601, ext. 2\n602"), ["601, ext. 2", "602"])
        XCTAssertNil(ContactLines.read(propertyKey: "note", text: "a@b.cz"))
    }
}
