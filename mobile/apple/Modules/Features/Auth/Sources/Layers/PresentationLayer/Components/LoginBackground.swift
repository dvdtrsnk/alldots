import DesignSystem
import SwiftUI

/// The page behind the sign-in form: the blue and gold of the app's logo as a haze over the top of the screen, which
/// fades into the colour of the app's paper below, all under a fine grain that is strongest at the top.
struct LoginBackground: View {

    // MARK: - Body
    var body: some View {
        MeshGradient(
            width: 3,
            height: 4,
            points: [
                [0, 0], [0.5, 0], [1, 0],
                [0, 0.24], [0.56, 0.2], [1, 0.26],
                [0, 0.52], [0.46, 0.5], [1, 0.54],
                [0, 1], [0.5, 1], [1, 1]
            ],
            colors: Self.colors
        )
        .overlay { LoginGrain() }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    /// Three columns, from the top row to the bottom one, which is the colour of the paper.
    private static let colors: [Color] = [
        Color(light: 0x8FB2D3, dark: 0x1D466C),
        Color(light: 0xC3CFD6, dark: 0x25323F),
        Color(light: 0xE9CF9C, dark: 0x5A4524),
        Color(light: 0xA9C4DD, dark: 0x173551),
        Color(light: 0xDCDFDC, dark: 0x1B222A),
        Color(light: 0xEBD9B6, dark: 0x3A2F1D),
        Color(light: 0xE3EAF0, dark: 0x0F161D),
        Color(light: 0xF1F1EE, dark: 0x0F1215),
        Color(light: 0xF5EFE3, dark: 0x15130F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F)
    ]
}

/// An even grain of tiny dark and light dots. They come from a fixed seed and are drawn once into a small tile that
/// repeats over the page.
private struct LoginGrain: View {

    // MARK: - Dependencies
    @Environment(\.colorScheme)
    private var colorScheme

    // MARK: - Body
    var body: some View {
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
    LoginBackground().environment(\.colorScheme, .light)
}

#Preview("Dark") {
    LoginBackground().environment(\.colorScheme, .dark)
}
