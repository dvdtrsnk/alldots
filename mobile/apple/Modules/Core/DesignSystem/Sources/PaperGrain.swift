import SwiftUI

/// The grain over the paper of the launch and sign-in screens: tiny dark and light dots, strongest at the top. They
/// come from a fixed seed and are drawn once into a small tile that repeats over the page from its top left corner, so
/// the grain of two full-screen pages is the same dot for dot. The launch storyboard shows this grain from images of
/// its own (`Launch.xcassets` of the app), which a change here must be made in too.
public struct PaperGrain: View {

    // MARK: - Dependencies
    @Environment(\.colorScheme)
    private var colorScheme

    // MARK: - Init
    public init() {}

    // MARK: - Body
    public var body: some View {
        if let tile = Self.tile {
            Image(decorative: tile, scale: Self.scale)
                .resizable(resizingMode: .tile)
                .opacity(colorScheme == .dark ? 0.55 : 0.6)
                .mask { LinearGradient(colors: [.black, .black.opacity(0.35)], startPoint: .top, endPoint: .bottom) }
                .allowsHitTesting(false)
        }
    }

    // MARK: - Tile
    /// `side` points square at `scale` pixels a point, one dot for every `areaPerDot` points.
    private static let tile: CGImage? = {
        let pixels = Int(side * scale)
        let context = CGContext(
            data: nil,
            width: pixels,
            height: pixels,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        guard let context else { return nil }
        context.scaleBy(x: scale, y: scale)
        var random = SeededRandom(state: 0x5EED)
        for _ in 0..<Int(side * side / areaPerDot) {
            let origin = CGPoint(x: random.next() * side, y: random.next() * side)
            let white: CGFloat = random.next() < 0.5 ? 0 : 1
            context.setFillColor(CGColor(gray: white, alpha: 0.05 + random.next() * 0.17))
            context.fill(CGRect(origin: origin, size: dotSize))
        }
        return context.makeImage()
    }()

    private static let side: CGFloat = 192
    private static let scale: CGFloat = 3
    private static let areaPerDot: CGFloat = 1.1
    private static let dotSize = CGSize(width: 0.7, height: 0.7)
}

/// A small linear congruential generator, so the grain is the same on every launch.
private struct SeededRandom {

    var state: UInt64

    /// The next value in `0..<1`.
    mutating func next() -> CGFloat {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return CGFloat(state >> 11) / CGFloat(UInt64(1) << 53)
    }
}

// MARK: - Preview
#Preview("Light") {
    PaperGrain().background(Color(white: 0.9)).environment(\.colorScheme, .light)
}

#Preview("Dark") {
    PaperGrain().background(Color(white: 0.1)).environment(\.colorScheme, .dark)
}
