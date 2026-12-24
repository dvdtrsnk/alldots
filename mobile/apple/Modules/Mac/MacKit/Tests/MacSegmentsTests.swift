import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacSegmentsTests: XCTestCase {

    /// The answer to an invitation counts on it: the same answer again asks whether it is for all events.
    func testAClickOnTheSelectedSegmentChoosesItAgain() async throws {
        let choice = Choice()
        let view = ShownView(Segments(choice: choice), size: CGSize(width: 300, height: 60))
        defer { view.close() }
        try await Task.sleep(for: .milliseconds(100))

        // Only segments that fill their place reach the end of it.
        let end = CGPoint(x: 290, y: 30)
        try await view.click(end)
        await view.until { choice.chosen.count == 1 }
        XCTAssertEqual(choice.chosen, [2])
        try await view.click(end)
        await view.until { choice.chosen.count == 2 }
        XCTAssertEqual(choice.chosen, [2, 2])
    }
}

@MainActor
private final class Choice: ObservableObject {

    @Published private(set) var selected = 0
    private(set) var chosen: [Int] = []

    func choose(_ value: Int) {
        chosen.append(value)
        selected = value
    }
}

private struct Segments: View {

    @ObservedObject var choice: Choice

    var body: some View {
        Picker(selection: Binding(get: { choice.selected }, set: choice.choose)) {
            ForEach(0..<3, id: \.self) { Text(verbatim: "Choice \($0)").tag($0) }
        } label: {
            EmptyView()
        }
        .macSegments(fills: true)
    }
}
