#if os(iOS)
import DesignSystem
import SwiftUI
import XCTest

@testable import Alldots

/// The launch storyboard shows from images what `LaunchCover` draws in its first frame, so the cover can take the
/// storyboard's place without a visible change.
final class LaunchScreenTests: XCTestCase {

    @MainActor
    func testTheStoryboardShowsTheFirstFrameOfTheCover() throws {
        for style in [UIUserInterfaceStyle.light, .dark] {
            let storyboard = UIStoryboard(name: "LaunchScreen", bundle: .main)
            let launchScreen = try pixels(of: XCTUnwrap(storyboard.instantiateInitialViewController()), in: style)
            let frame = ZStack {
                LaunchPaper()
                LaunchLogo(time: 0, reducesMotion: false)
            }
            let cover = try pixels(of: UIHostingController(rootView: frame.ignoresSafeArea()), in: style)
            // Without the grain the comparison would say nothing about it.
            let plain = Image(decorative: "LaunchPaper").resizable().ignoresSafeArea()
            let paper = try pixels(of: UIHostingController(rootView: plain), in: style)

            XCTAssertLessThan(difference(launchScreen, cover), 0.5, "style \(style.rawValue)")
            XCTAssertGreaterThan(difference(paper, cover), 1, "style \(style.rawValue)")
        }
    }

    // MARK: - Helpers
    /// The mean difference of a channel, of 255.
    private func difference(_ one: [UInt8], _ other: [UInt8]) -> Double {
        XCTAssertEqual(one.count, other.count)
        let sum = zip(one, other).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
        return Double(sum) / Double(one.count)
    }

    /// The picture of a window that shows `controller`, four bytes a pixel: a strip down its middle, wider than the
    /// gold dot, which holds every part of the launch screen and keeps the comparison quick.
    @MainActor
    private func pixels(of controller: UIViewController, in style: UIUserInterfaceStyle) throws -> [UInt8] {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let strip = window.bounds.insetBy(dx: window.bounds.midX - 40, dy: 0)
        let picture = UIGraphicsImageRenderer(bounds: strip).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: picture)
        attachment.lifetime = .deleteOnSuccess
        add(attachment)
        let image = try XCTUnwrap(picture.cgImage)
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let context = try XCTUnwrap(CGContext(
            data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return bytes
    }
}
#endif
