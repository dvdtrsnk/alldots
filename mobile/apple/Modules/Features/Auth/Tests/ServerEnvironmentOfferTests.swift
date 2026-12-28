import CoreKit
import XCTest

@testable import AuthFeature

final class ServerEnvironmentOfferTests: XCTestCase {

    func testANormalBuildOffersNoPreview() {
        XCTAssertEqual(ServerEnvironment.offered(preview: nil), [.production, .development])
    }

    func testAPreviewBuildOffersThePreview() {
        let preview = PreviewConfiguration(
            serverURL: "https://mini.example.ts.net:44100", label: "T1", iteration: 1, email: "a@b.test", password: "x"
        )
        XCTAssertEqual(ServerEnvironment.offered(preview: preview), [.production, .development, .preview])
    }
}
