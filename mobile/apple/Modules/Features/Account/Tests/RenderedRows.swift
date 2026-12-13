import SwiftUI

/// The pixels of a band of rows of a rendered image, to tell two renderings of a view apart.
struct RenderedRows: Equatable, CustomStringConvertible {

    // MARK: - Properties
    private let bytes: [UInt8]

    /// Whether anything but one flat color was drawn.
    var hasInk: Bool {
        guard let first = bytes.first else { return false }
        return bytes.contains { $0 != first }
    }

    var description: String { "RenderedRows(\(bytes.count) bytes)" }

    // MARK: - Init
    /// The rows of `image` from the fraction `top` of its height to the fraction `bottom`.
    init?(_ image: CGImage, from top: Double, to bottom: Double) {
        let width = image.width
        let first = Int(Double(image.height) * top)
        let rows = Int(Double(image.height) * bottom) - first
        guard rows > 0 else { return nil }
        var pixels = [UInt8](repeating: 0, count: width * rows * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard
                let context = CGContext(
                    data: buffer.baseAddress,
                    width: width,
                    height: rows,
                    bitsPerComponent: 8,
                    bytesPerRow: width * 4,
                    space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                )
            else { return false }
            context.draw(image, in: CGRect(x: 0, y: rows + first - image.height, width: width, height: image.height))
            return true
        }
        guard drawn else { return nil }
        bytes = pixels
    }
}
