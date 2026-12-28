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

    func testAPictureOfATenantIsReadByTheModelsOfThatTenant() async throws {
        let blob = UUID().uuidString
        var asked: [String] = []
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in
            asked.append("own")
            return ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .unavailable))
        }
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.item = { _, _ in
                asked.append(spaceId)
                return ScriptedItemScreenModel(state: self.item(blob, preview: self.preview(blob, .ready, self.pixel)))
            }
            return space
        }
        let held = try XCTUnwrap(HeldPicture(
            itemId: "i1", spaceId: "s", picture: ItemPicture(propertyKey: "cover", blobId: blob)
        ))
        let image = await ItemPictureLoader().image(of: held, models: models)
        XCTAssertNotNil(image)
        XCTAssertEqual(asked, ["s"])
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
    private func picture(_ blob: String) throws -> HeldPicture {
        try XCTUnwrap(HeldPicture(itemId: "i1", picture: ItemPicture(propertyKey: "cover", blobId: blob)))
    }

    private func item(_ blob: String, preview: PreviewView? = nil) -> ItemState {
        ItemState(phase: .content, preview: preview, picture: ItemPicture(propertyKey: "cover", blobId: blob))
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
