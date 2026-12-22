import AppKit
import CoreKit
@testable import MacJournal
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

    func testAFileTheServerWouldRefuseIsNotAttached() async throws {
        let url = try write(Data("text".utf8), named: "poznámka.txt")
        await assertProblem(.unsupported, reading: url)
        await assertProblem(.unreadable, reading: url.deletingLastPathComponent().appending(path: "missing.pdf"))
    }

    // MARK: - Pictures
    func testAPictureOfAnotherTypeBecomesAPNG() async throws {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        let url = try write(try XCTUnwrap(bitmap.tiffRepresentation), named: "mapa.tiff")
        let file = try await CaptureFile.read(url)
        XCTAssertEqual(file.filename, "mapa.png")
        XCTAssertEqual(file.mimeType, "image/png")
        XCTAssertEqual(Data(base64Encoded: file.base64)?.prefix(4), Data([0x89, 0x50, 0x4E, 0x47]))
    }

    func testAPictureThatIsNoneCannotBeRead() {
        XCTAssertThrowsError(
            try CaptureFile.picture(Data("x".utf8), type: .tiff, named: "x", source: .files)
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
        guard case .picture(_, .png) = CapturePaste(pasteboard) else { return XCTFail("Not a picture") }
        pasteboard.clearContents()
        pasteboard.writeObjects([URL(filePath: "/tmp/a.pdf") as NSURL])
        guard case .files(let urls) = CapturePaste(pasteboard) else { return XCTFail("Not a file") }
        XCTAssertEqual(urls.map(\.lastPathComponent), ["a.pdf"])
    }

    // MARK: - Helpers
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
