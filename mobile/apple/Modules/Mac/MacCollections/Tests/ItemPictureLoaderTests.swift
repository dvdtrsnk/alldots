import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemPictureLoaderTests: XCTestCase {

    // MARK: - Properties
    /// A GIF of one pixel.
    private let pixel = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

    // MARK: - Tests
    func testAPictureIsReadThroughItsItemOnceAndKept() async throws {
        let blob = UUID().uuidString
        var made = 0
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in
            made += 1
            return ScriptedItemScreenModel(state: self.item(blob, preview: self.preview(blob, .ready, self.pixel)))
        }
        let loader = ItemPictureLoader()
        let picture = try picture(blob)
        XCTAssertNil(loader.kept(picture))
        let image = await loader.image(of: picture, models: models)
        XCTAssertEqual(image?.width, 1)
        XCTAssertNotNil(loader.kept(picture))
        _ = await loader.image(of: picture, models: models)
        XCTAssertEqual(made, 1)
    }

    /// More of them than are read at once: one that never ended would keep the others waiting.
    func testAnItemWithoutThePictureAndAFailureLeaveTheirTurnToTheNext() async throws {
        let blob = UUID().uuidString
        let states = [
            ItemState(phase: .error, failure: .unavailable),
            ItemState(phase: .content),
            item("another"),
            item(blob, preview: preview(blob, .error, nil)),
            item(blob, preview: preview(blob, .ready, "no picture"))
        ]
        let loader = ItemPictureLoader()
        for state in states {
            let models = ScriptedScreenModelFactory()
            models.item = { _, _ in ScriptedItemScreenModel(state: state) }
            let image = await loader.image(of: try picture(blob), models: models)
            XCTAssertNil(image)
        }
    }

    // MARK: - Helpers
    private func picture(_ blob: String) throws -> ItemPicture {
        try XCTUnwrap(ItemPicture(itemId: "i1") { $0 == "cover" ? content(blob) : nil })
    }

    private func content(_ blob: String) -> FieldContent {
        .blob(blobId: blob, filename: nil, mimeType: "image/gif", byteSize: 1)
    }

    private func item(_ blob: String, preview: PreviewView? = nil) -> ItemState {
        let cover = FieldView(
            propertyKey: "cover",
            name: "Cover",
            kind: .file,
            content: content(blob),
            options: [],
            editable: true,
            origin: nil
        )
        return ItemState(phase: .content, fields: [cover], preview: preview)
    }

    private func preview(_ blob: String, _ status: PreviewStatus, _ base64: String?) -> PreviewView {
        PreviewView(
            blobId: blob,
            filename: nil,
            mimeType: "image/gif",
            status: status,
            base64: base64,
            failure: nil
        )
    }
}
