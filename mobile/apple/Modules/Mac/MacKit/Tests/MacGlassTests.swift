import AppKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacGlassTests: XCTestCase {

    func testAGroupIsAsWideAsItsButtonsAndNothingWithoutAny() {
        XCTAssertEqual(size(MacGlassGroup { EmptyView() }), .zero)
        XCTAssertEqual(size(MacGlassGroup { ConditionalButtons(count: 0) }), .zero)
        XCTAssertEqual(size(MacGlassGroup { ConditionalButtons(count: 1) }), CGSize(width: 29, height: 28))
        let chevron = MacGlassGroup { Button {} label: { Image(systemName: "chevron.left") } }
        XCTAssertEqual(size(chevron), CGSize(width: 28, height: 28))
        let three = MacGlassGroup { ConditionalButtons(count: 2, hasMore: true) }
        XCTAssertEqual(size(three), CGSize(width: 82, height: 28))
    }

    func testAViewApartKeepsItsPlaceBetweenTheCapsules() async {
        let places = Places()
        let row = HStack(spacing: 8) {
            MacGlassGroup {
                PlacedButton(id: "first", places: places)
                PlacedButton(id: "apart", places: places).macApart()
                PlacedButton(id: "last", places: places)
            }
        }
        let view = ShownView(row.coordinateSpace(.named(Places.space)), size: CGSize(width: 300, height: 60))
        defer { view.close() }
        await view.until { places.offsets.count == 3 }
        XCTAssertEqual(places.offsets.sorted { $0.value < $1.value }.map(\.key), ["first", "apart", "last"])
        // Three pieces with two gaps, where one capsule would have none.
        XCTAssertEqual(size(row).width, 29 + 8 + 27 + 8 + 29)
    }

    func testAFloatingBarHasOneHeightForALineAndGrowsWithMore() {
        XCTAssertEqual(size(MacFloatingBar { Text(verbatim: "One") }).height, 40)
        XCTAssertEqual(size(MacFloatingBar { Button("One") {}.macButton(.primary) }).height, 40)
        XCTAssertGreaterThan(size(MacFloatingBar { Text(verbatim: "One\nTwo\nThree") }).height, 40)
    }

    func testNothingIsAnimatedWithReduceMotion() {
        XCTAssertNil(MacMetrics.motion(.default, isReduced: true))
        XCTAssertEqual(MacMetrics.motion(.default, isReduced: false), .default)
    }

    /// Glass gives the AppKit views on it a vibrant appearance.
    func testTheTextOfAnAppKitViewHasItsFullStrengthOnGlass() throws {
        for name in [NSAppearance.Name.aqua, .vibrantLight, .darkAqua, .vibrantDark] {
            XCTAssertGreaterThan(try color(MacColors.text, in: name).alphaComponent, 0.8, name.rawValue)
        }
    }

    func testWhiteIsReadableOnTheSelectedDay() throws {
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            let fill = try color(NSColor(MacColors.selection), in: name)
            XCTAssertGreaterThan(1.05 / (luminance(of: fill) + 0.05), 4.5, name.rawValue)
        }
    }

    private func color(_ color: NSColor, in name: NSAppearance.Name) throws -> NSColor {
        var resolved: NSColor?
        try XCTUnwrap(NSAppearance(named: name)).performAsCurrentDrawingAppearance {
            resolved = color.usingColorSpace(.sRGB)
        }
        return try XCTUnwrap(resolved)
    }

    /// The relative luminance of WCAG.
    private func luminance(of color: NSColor) -> CGFloat {
        let parts = [color.redComponent, color.greenComponent, color.blueComponent].map { part in
            part <= 0.03928 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]
    }

    private func size(_ view: some View) -> CGSize { NSHostingView(rootView: view).fittingSize }
}

/// Actions of a page that show only under a condition of their own.
private struct ConditionalButtons: View {

    let count: Int
    var hasMore = false

    var body: some View {
        ForEach(0..<count, id: \.self) { _ in Button {} label: { Image(systemName: "plus") } }
        if hasMore { Button {} label: { Image(systemName: "ellipsis") } }
    }
}

/// Where the buttons of a group ended up.
@MainActor
private final class Places {

    static let space = "row"

    var offsets: [String: CGFloat] = [:]
}

private struct PlacedButton: View {

    let id: String
    let places: Places

    var body: some View {
        Button {} label: { Image(systemName: "plus") }
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Places.space)).minX } action: { offset in
                places.offsets[id] = offset
            }
    }
}
