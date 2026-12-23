import CoreGraphics
import CoreKit
import ImageIO
import UniformTypeIdentifiers
import XCTest

@testable import JournalFeature

final class CaptureFileTests: XCTestCase {

    func testAFileIsReadWithItsNameTypeAndBytes() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).pdf")
        try Data("abc".utf8).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let file = try CaptureFile.read(url)
        XCTAssertEqual(file.filename, url.lastPathComponent)
        XCTAssertEqual(file.mimeType, "application/pdf")
        XCTAssertEqual(file.base64, "YWJj")
    }

    func testAFileWithoutAKnownExtensionIsGenericBinary() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).zzqq")
        try Data([1]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertEqual(try CaptureFile.read(url).mimeType, "application/octet-stream")
    }

    func testAMissingFileIsAnError() {
        let url = FileManager.default.temporaryDirectory.appending(path: "missing-\(UUID().uuidString).pdf")
        XCTAssertThrowsError(try CaptureFile.read(url))
    }

    func testAPictureTheServerDoesNotKeepBecomesAJPEG() throws {
        let heic = try makeHEIC()
        let photo = try CaptureFile.photo(heic, type: .heic, named: "Photo")
        XCTAssertEqual(photo.filename, "Photo.jpeg")
        XCTAssertEqual(photo.mimeType, "image/jpeg")
        XCTAssertEqual(Data(base64Encoded: photo.base64)?.prefix(3), Data([0xFF, 0xD8, 0xFF]))
        let url = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).heic")
        try heic.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertEqual(try CaptureFile.read(url).mimeType, "image/jpeg")
    }

    func testThePickerOffersEveryTypeTheServerKeepsAndPictures() {
        for type in InboxCaptureAttachment.acceptedMimeTypes {
            XCTAssertTrue(CaptureFile.acceptedTypes.contains { $0.preferredMIMEType == type }, type)
        }
        XCTAssertTrue(CaptureFile.acceptedTypes.contains(.image))
        XCTAssertFalse(CaptureFile.acceptedTypes.contains { UTType.plainText.conforms(to: $0) })
    }

    func testAPhotoIsNamedWithTheExtensionOfItsType() throws {
        let png = try CaptureFile.photo(Data("abc".utf8), type: .png, named: "Photo 08:15")
        XCTAssertEqual(png, CaptureFile(filename: "Photo 08:15.png", mimeType: "image/png", base64: "YWJj"))
        let unknown = try CaptureFile.photo(makeHEIC(), type: nil, named: "Photo")
        XCTAssertEqual([unknown.filename, unknown.mimeType], ["Photo.jpeg", "image/jpeg"])
        XCTAssertEqual(Data(base64Encoded: unknown.base64)?.prefix(3), Data([0xFF, 0xD8, 0xFF]))
    }

    func testAPictureThatCannotBecomeAJPEGIsNotAttached() throws {
        let broken = Data("abc".utf8)
        for type in [UTType.heic, .svg, nil] {
            let name = type?.identifier ?? "unknown"
            XCTAssertThrowsError(try CaptureFile.photo(broken, type: type, named: "Photo"), name)
        }
        let url = FileManager.default.temporaryDirectory.appending(path: "capture-\(UUID().uuidString).heic")
        try broken.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertThrowsError(try CaptureFile.read(url))
    }

    // MARK: - Helpers
    private func makeHEIC() throws -> Data {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        let data = NSMutableData()
        let writer = try XCTUnwrap(
            CGImageDestinationCreateWithData(data, UTType.heic.identifier as CFString, 1, nil)
        )
        CGImageDestinationAddImage(writer, try XCTUnwrap(context.makeImage()), nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer))
        return data as Data
    }
}
