import CoreKit
@testable import MacCollections
import XCTest

final class TemporaryFileTests: XCTestCase {

    func testTwoFilesOfOneNameHaveTheirOwnFoldersAndLeaveNothingBehind() throws {
        let first = try XCTUnwrap(TemporaryFile.write(preview(filename: "Smlouva 1/2.pdf")))
        let second = try XCTUnwrap(TemporaryFile.write(preview(filename: "Smlouva 1/2.pdf")))
        XCTAssertNotEqual(first, second)
        for url in [first, second] {
            XCTAssertEqual(url.lastPathComponent, "Smlouva 1-2.pdf")
            XCTAssertEqual(try Data(contentsOf: url), Data("text".utf8))
            TemporaryFile.remove(url)
            XCTAssertFalse(FileManager.default.fileExists(atPath: url.deletingLastPathComponent().path))
        }
    }

    func testAFileWithoutANameIsNamedByItsBlobAndOneWithoutBytesIsNotWritten() throws {
        let url = try XCTUnwrap(TemporaryFile.write(preview(filename: nil)))
        defer { TemporaryFile.remove(url) }
        XCTAssertEqual(url.lastPathComponent, "blob")
        XCTAssertNil(TemporaryFile.write(preview(filename: "a.pdf", base64: nil)))
    }

    // MARK: - Helpers
    private func preview(filename: String?, base64: String? = Data("text".utf8).base64EncodedString()) -> PreviewView {
        PreviewView(
            blobId: "blob", filename: filename, mimeType: "application/pdf", status: .ready, base64: base64,
            failure: nil
        )
    }
}
