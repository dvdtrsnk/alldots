import AppKit
import ImageIO
@testable import MacInbox
import SwiftUI
import UniformTypeIdentifiers
import XCTest

final class CaptureFileTests: XCTestCase {

    // MARK: - Files
    func testAFileOfAKeptTypeIsReadWithItsNameAndType() async throws {
        let url = try write(Data("%PDF-1".utf8), named: "Faktura.pdf")
        let file = try await CaptureFile.read(url)
        XCTAssertEqual(file, CaptureFile(
            filename: "Faktura.pdf",
            mimeType: "application/pdf",
            base64: Data("%PDF-1".utf8).base64EncodedString(),
            source: .files
        ))
    }

    func testAFileKnowsItsSize() {
        for size in 0...4 {
            let text = Data(repeating: 1, count: size).base64EncodedString()
            XCTAssertEqual(CaptureFile(filename: "", mimeType: "", base64: text, source: .files).byteSize, size)
        }
    }

    func testAFileTheServerWouldRefuseIsNotAttached() async throws {
        let url = try write(Data("text".utf8), named: "poznámka.txt")
        await assertProblem(.unsupported, reading: url)
        await assertProblem(.unsupported, reading: try write(Data("RIFF".utf8), named: "nahrávka.wav"))
        // A ringtone is a kind of the kept MPEG-4 audio, but the server does not keep its media type.
        await assertProblem(.unsupported, reading: try write(Data("ftyp".utf8), named: "zvonění.m4r"))
        await assertProblem(.unreadable, reading: url.deletingLastPathComponent().appending(path: "missing.pdf"))
    }

    // MARK: - Pictures
    func testAPictureOfAnotherTypeBecomesAPNG() async throws {
        // Its name lies about what it is.
        let url = try write(try XCTUnwrap(makeBitmap().tiffRepresentation), named: "mapa.png")
        let file = try await CaptureFile.read(url)
        XCTAssertEqual(file.filename, "mapa.png")
        XCTAssertEqual(file.mimeType, "image/png")
        XCTAssertEqual(Data(base64Encoded: file.base64)?.prefix(4), Data([0x89, 0x50, 0x4E, 0x47]))
    }

    func testAPictureOfThePhotoLibraryIsReadByTheTypeOfAPicture() async throws {
        let bytes = try XCTUnwrap(makeBitmap().representation(using: .png, properties: [:]))
        let provider = NSItemProvider()
        provider.registerDataRepresentation(for: .png, visibility: .all) { completion in
            completion(bytes, nil)
            return nil
        }
        let picture = try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadTransferable(type: PickedPicture.self) { continuation.resume(with: $0) }
        }
        XCTAssertEqual(picture.data, bytes)
    }

    func testAPhotoOfTheIPhoneBecomesAJPEG() throws {
        let photo = NSMutableData()
        let writer = try XCTUnwrap(
            CGImageDestinationCreateWithData(photo, UTType.heic.identifier as CFString, 1, nil)
        )
        CGImageDestinationAddImage(writer, try XCTUnwrap(makeBitmap().cgImage), nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer))
        let file = try CaptureFile.picture(photo as Data, named: "Fotka", source: .photoLibrary)
        XCTAssertEqual(file.filename, "Fotka.jpg")
        XCTAssertEqual(file.mimeType, "image/jpeg")
        XCTAssertEqual(Data(base64Encoded: file.base64)?.prefix(3), Data([0xFF, 0xD8, 0xFF]))
    }

    func testAPictureTheServerKeepsStaysAsItIs() throws {
        let png = try XCTUnwrap(makeBitmap().representation(using: .png, properties: [:]))
        let file = try CaptureFile.picture(png, named: "Fotka", source: .files)
        XCTAssertEqual(file.base64, png.base64EncodedString())
    }

    func testAPictureThatIsNoneCannotBeRead() {
        XCTAssertThrowsError(
            try CaptureFile.picture(Data("x".utf8), named: "x", source: .files)
        ) { XCTAssertEqual($0 as? CaptureFileProblem, .unreadable) }
    }

    // MARK: - Paste
    @MainActor
    func testAPasteAttachesFilesAndPicturesAndLeavesTextToTheField() throws {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.setString("text", forType: .string)
        XCTAssertNil(CapturePaste(pasteboard))
        pasteboard.clearContents()
        pasteboard.setData(Data([1]), forType: .png)
        guard case .picture(Data([1])) = CapturePaste(pasteboard) else { return XCTFail("Not a picture") }
        pasteboard.clearContents()
        pasteboard.writeObjects([URL(filePath: "/tmp/a.pdf") as NSURL])
        guard case .files(let urls) = CapturePaste(pasteboard) else { return XCTFail("Not a file") }
        XCTAssertEqual(urls.map(\.lastPathComponent), ["a.pdf"])
    }

    // MARK: - Helpers
    private func makeBitmap() throws -> NSBitmapImageRep {
        try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
    }

    private func write(_ data: Data, named name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: name)
        try data.write(to: url)
        return url
    }

    private func assertProblem(_ problem: CaptureFileProblem, reading url: URL) async {
        do {
            _ = try await CaptureFile.read(url)
            XCTFail("Read \(url.lastPathComponent)")
        } catch {
            XCTAssertEqual(error, problem)
        }
    }
}
