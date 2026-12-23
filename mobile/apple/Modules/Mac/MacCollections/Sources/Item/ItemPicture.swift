import CoreKit
import ImageIO
import SwiftUI

/// Where the picture of an item is: the property that holds it and the blob behind it.
struct ItemPicture: Hashable, Sendable {

    // MARK: - Properties
    let itemId: String
    let propertyKey: String
    let blobId: String

    /// The properties a picture is looked for in, the person's own choice of a cover before the one Semp found.
    private static let keys = ["coverOverride", "cover", "photo"]

    // MARK: - Init
    /// The picture among the values of an item; nil when there is none or the person took the cover away.
    init?(itemId: String, contentOf content: (String) -> FieldContent?) {
        guard content("coverRemoved") != .flag(true) else { return nil }
        for key in Self.keys {
            if case .blob(let blobId, _, let mimeType, _)? = content(key), mimeType.hasPrefix("image/") {
                self.itemId = itemId
                propertyKey = key
                self.blobId = blobId
                return
            }
        }
        return nil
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
    func kept(_ picture: ItemPicture) -> CGImage? { images.object(forKey: picture.blobId as NSString) }

    func image(of picture: ItemPicture, models: any ScreenModelFactory) async -> CGImage? {
        if let kept = kept(picture) { return kept }
        await enter()
        defer { leave() }
        guard !Task.isCancelled else { return nil }
        if let kept = kept(picture) { return kept }
        let model = models.makeItem(itemId: picture.itemId, databaseKey: nil)
        var isAsked = false
        for await state in model.states() {
            if state.phase == .error { return nil }
            if state.phase == .content, !isAsked {
                // The item may hold another picture, or none, by the time it is read.
                let held = ItemPicture(itemId: picture.itemId) { key in
                    state.fields.first { $0.propertyKey == key }?.content
                }
                guard held == picture else { return nil }
                isAsked = true
                model.send(.preview(.load(propertyKey: picture.propertyKey)))
            }
            guard let preview = state.preview, preview.status != .loading else { continue }
            guard let base64 = preview.base64 else { return nil }
            let image = await Task.detached { Self.decode(base64) }.value
            if let image { images.setObject(image, forKey: picture.blobId as NSString) }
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
    let picture: ItemPicture?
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
                withAnimation(.easeOut(duration: 0.16)) { image = read }
            }
    }
}
