import CoreKit
import XCTest

@testable import CollectionsFeature

final class FilePreviewSheetTests: XCTestCase {

    private func field(_ key: String, _ content: FieldContent) -> FieldView {
        FieldView(
            propertyKey: key,
            name: key,
            kind: .file,
            content: content,
            options: [],
            editable: true,
            origin: nil
        )
    }

    func testAPreviewIsRetriedByThePropertyThatHoldsItsBlob() {
        let fields = [
            field("title", .text("Invoice")),
            field("scan", .blob(blobId: "b1", filename: "scan.pdf", mimeType: "application/pdf", byteSize: 10)),
            field("photo", .blob(blobId: "b2", filename: "photo.png", mimeType: "image/png", byteSize: 20))
        ]
        XCTAssertEqual(FilePreviewSheet.propertyKey(of: "b2", in: fields), "photo")
        XCTAssertEqual(FilePreviewSheet.propertyKey(of: "b1", in: fields), "scan")
        XCTAssertNil(FilePreviewSheet.propertyKey(of: "gone", in: fields))
    }

    func testAPreviewedFileIsWrittenUnderItsNameInAFolderOfItsOwnAndRemovedWithIt() throws {
        let bytes = Data([1, 2, 3])
        let first = try XCTUnwrap(FilePreviewSheet.writeTemporaryFile(bytes, named: "scan.pdf"))
        let second = try XCTUnwrap(FilePreviewSheet.writeTemporaryFile(Data([9]), named: "scan.pdf"))
        defer {
            FilePreviewSheet.removeTemporaryFile(first)
            FilePreviewSheet.removeTemporaryFile(second)
        }

        XCTAssertEqual(first.lastPathComponent, "scan.pdf")
        XCTAssertNotEqual(first, second)
        XCTAssertEqual(try Data(contentsOf: first), bytes)
        XCTAssertEqual(try Data(contentsOf: second), Data([9]))

        FilePreviewSheet.removeTemporaryFile(first)

        XCTAssertFalse(FileManager.default.fileExists(atPath: first.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: first.deletingLastPathComponent().path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: second.path))
    }
}
