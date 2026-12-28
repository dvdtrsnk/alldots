import CoreKit
import ImageIO
import MacKit
import SwiftUI

/// The picture of the item `itemId`, as a view of it asks for it.
struct HeldPicture: Hashable, Sendable {

    // MARK: - Properties
    let itemId: String
    /// The tenant the item is in, `nil` for the person's own.
    let spaceId: String?
    let picture: ItemPicture

    // MARK: - Init
    init?(itemId: String, spaceId: String? = nil, picture: ItemPicture?) {
        guard let picture else { return nil }
        self.itemId = itemId
        self.spaceId = spaceId
        self.picture = picture
    }
}

/// Reads the pictures of items, a few at a time, and keeps the drawn ones for as long as the app has the memory. The
/// shared layer hands out a file only through the screen model of its item, so each picture borrows one for as long as
/// it takes to read it.
@MainActor
final class ItemPictureLoader {

    // MARK: - Properties
    static let shared = ItemPictureLoader()
    private let images = NSCache<NSString, CGImage>()
    private var running = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private static let limit = 3
    /// The longest side a picture is drawn at, in pixels.
    private nonisolated static let pixels = 900

    // MARK: - Methods
    func kept(_ held: HeldPicture) -> CGImage? { images.object(forKey: held.picture.blobId as NSString) }

    func image(of held: HeldPicture, models: any ScreenModelFactory) async -> CGImage? {
        if let kept = kept(held) { return kept }
        await enter()
        defer { leave() }
        guard !Task.isCancelled else { return nil }
        if let kept = kept(held) { return kept }
        let model = models.content(in: held.spaceId).makeItem(itemId: held.itemId, databaseKey: nil)
        var isAsked = false
        for await state in model.states() {
            if state.phase == .error { return nil }
            if state.phase == .content, !isAsked {
                // The item may hold another picture, or none, by the time it is read.
                guard state.picture == held.picture else { return nil }
                isAsked = true
                model.send(.preview(.load(propertyKey: held.picture.propertyKey)))
            }
            guard let preview = state.preview, preview.status != .loading else { continue }
            guard let base64 = preview.base64 else { return nil }
            let image = await Task.detached { Self.decode(base64) }.value
            if let image { images.setObject(image, forKey: held.picture.blobId as NSString) }
            return image
        }
        return nil
    }

    // MARK: - Turns
    private func enter() async {
        if running < Self.limit {
            running += 1
        } else {
            await withCheckedContinuation { waiting.append($0) }
        }
    }

    /// Hands the turn to the next one that waits, so `running` stays.
    private func leave() {
        if waiting.isEmpty { running -= 1 } else { waiting.removeFirst().resume() }
    }

    // MARK: - Decoding
    private nonisolated static func decode(_ base64: String) -> CGImage? {
        guard
            let data = Data(base64Encoded: base64),
            let source = CGImageSourceCreateWithData(data as CFData, nil)
        else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels
        ] as CFDictionary)
    }
}

/// The picture of an item, filling the frame it is given, over what `placeholder` draws until it is there.
struct ItemPictureView<Placeholder: View>: View {

    // MARK: - Dependencies
    let picture: HeldPicture?
    @ViewBuilder let placeholder: Placeholder
    @Environment(\.screenModels)
    private var models
    @State private var image: CGImage?

    // MARK: - Body
    var body: some View {
        placeholder
            .overlay {
                if let image = image ?? picture.flatMap(ItemPictureLoader.shared.kept) {
                    Color.clear
                        .overlay { Image(decorative: image, scale: 2).resizable().scaledToFill() }
                        .clipped()
                        .transition(.opacity)
                }
            }
            .task(id: picture) {
                guard let picture, let models else {
                    image = nil
                    return
                }
                let read = await ItemPictureLoader.shared.image(of: picture, models: models)
                // The row shows another picture by now, and its own task has the word.
                guard !Task.isCancelled else { return }
                withAnimation(MacMetrics.animation) { image = read }
            }
    }
}
