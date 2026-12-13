import XCTest

@testable import CoreKit

final class PreviewConfigurationTests: XCTestCase {

    private func info(_ overrides: [String: Any] = [:]) -> [String: Any] {
        var values: [String: Any] = [
            "AlldotsPreviewServerURL": "https://mini.example.ts.net:44100",
            "AlldotsPreviewLabel": "T12",
            "AlldotsPreviewIteration": "3",
            "AlldotsPreviewEmail": "preview-t12@alldots.test",
            "AlldotsPreviewPassword": "secret"
        ]
        values.merge(overrides) { _, new in new }
        return values
    }

    func testReadsEveryKeyTheBuildScriptWrites() throws {
        let configuration = try XCTUnwrap(PreviewConfiguration(info: info()))
        XCTAssertEqual(configuration.serverURL, "https://mini.example.ts.net:44100")
        XCTAssertEqual(configuration.label, "T12")
        XCTAssertEqual(configuration.iteration, 3)
        XCTAssertEqual(configuration.email, "preview-t12@alldots.test")
        XCTAssertEqual(configuration.stamp, "T12-3")
        XCTAssertEqual(configuration.bannerText, "PREVIEW T12 · 3")
    }

    func testAcceptsAnIntegerIterationAndDropsATrailingSlash() throws {
        let configuration = try XCTUnwrap(
            PreviewConfiguration(info: info(["AlldotsPreviewIteration": 7, "AlldotsPreviewServerURL": "https://h:1/"]))
        )
        XCTAssertEqual(configuration.iteration, 7)
        XCTAssertEqual(configuration.serverURL, "https://h:1")
    }

    func testAnyMissingKeyMeansNoPreview() {
        for key in [
            "AlldotsPreviewServerURL", "AlldotsPreviewLabel", "AlldotsPreviewIteration", "AlldotsPreviewEmail",
            "AlldotsPreviewPassword"
        ] {
            var values = info()
            values.removeValue(forKey: key)
            XCTAssertNil(PreviewConfiguration(info: values), key)
        }
    }

    func testAnAddressThatIsNotHTTPSOrAnEmptyValueMeansNoPreview() {
        XCTAssertNil(PreviewConfiguration(info: info(["AlldotsPreviewServerURL": "http://mini:4100"])))
        XCTAssertNil(PreviewConfiguration(info: info(["AlldotsPreviewLabel": ""])))
        XCTAssertNil(PreviewConfiguration(info: info(["AlldotsPreviewIteration": "three"])))
    }

    func testNormalBuildInfoHasNoPreview() {
        XCTAssertNil(PreviewConfiguration(info: [:]))
    }

    func testTheLocalAddressIsKeptOnlyForLoopbackHTTP() throws {
        let loopback = ["AlldotsPreviewLocalServerURL": "http://127.0.0.1:4100"]
        let local = try XCTUnwrap(PreviewConfiguration(info: info(loopback)))
        XCTAssertEqual(local.localServerURL, "http://127.0.0.1:4100")
        for other in ["https://127.0.0.1:4100", "http://mini.example:4100", "garbage"] {
            let configuration = try XCTUnwrap(PreviewConfiguration(info: info(["AlldotsPreviewLocalServerURL": other])))
            XCTAssertNil(configuration.localServerURL, other)
        }
    }

    func testTheFirstAddressThatAnswersIsChosenAndTheOtherOneIsTheFallback() throws {
        let configuration = try XCTUnwrap(
            PreviewConfiguration(info: info(["AlldotsPreviewLocalServerURL": "http://127.0.0.1:4100"]))
        )
        let publicURL = "https://mini.example.ts.net:44100"
        XCTAssertEqual(configuration.reaching { _ in true }.serverURL, publicURL)
        XCTAssertEqual(configuration.reaching { $0.hasPrefix("http://") }.serverURL, "http://127.0.0.1:4100")
        XCTAssertEqual(configuration.reaching { _ in false }.serverURL, publicURL)
    }
}
