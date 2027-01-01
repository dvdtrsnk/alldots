import ImageIO
import UniformTypeIdentifiers
import XCTest

@testable import CoreKit

final class SempPickedFileTests: XCTestCase {

    func testAHEICPhotoBecomesAJPEG() throws {
        let file = SempPickedFile.converting(try heic(), type: .heic, name: "photo.heic")

        XCTAssertEqual(file.name, "photo.jpg")
        XCTAssertEqual(file.mimeType, "image/jpeg")
        XCTAssertEqual(Array(file.data.prefix(2)), [0xFF, 0xD8])
    }

    func testAHEICPhotoThatCannotBeConvertedKeepsItsBytesNameAndType() {
        let broken = Data([1, 2, 3])

        let file = SempPickedFile.converting(broken, type: .heic, name: "photo.heic")

        XCTAssertEqual(file, SempPickedFile(name: "photo.heic", mimeType: "image/heic", data: broken))
    }

    private func heic() throws -> Data {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        let image = try XCTUnwrap(context.makeImage())
        let data = NSMutableData()
        let destination = try XCTUnwrap(
            CGImageDestinationCreateWithData(data, UTType.heic.identifier as CFString, 1, nil)
        )
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }
}
