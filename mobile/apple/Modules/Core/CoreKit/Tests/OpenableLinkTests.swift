import CoreKit
import Foundation
import XCTest

final class OpenableLinkTests: XCTestCase {

    func testOnlyAWebAndAMailAddressIsOpenedFromContent() throws {
        let cases = [
            "https://a.cz": true, "HTTP://a.cz/x": true, "mailto:a@b.cz": true, "file:///etc/hosts": false,
            "smb://server/share": false, "other-app://go": false, "javascript:alert(1)": false, "a.cz": false
        ]
        for (address, isOpenable) in cases {
            XCTAssertEqual(try XCTUnwrap(URL(string: address)).isOpenable, isOpenable, address)
        }
    }
}
