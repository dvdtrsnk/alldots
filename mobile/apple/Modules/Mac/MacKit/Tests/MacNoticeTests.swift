import AppKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacNoticeTests: XCTestCase {

    func testANoticeShowsUntilThePersonClosesIt() async throws {
        let failure = Failure()
        let view = ShownView(NoticePage(failure: failure), size: CGSize(width: 400, height: 200))
        defer { view.close() }
        failure.text = "Not saved."
        try await Task.sleep(for: .milliseconds(400))
        // The bar is centred and stands 16 above the bottom; its button is at its trailing end.
        let bar = NSHostingView(rootView: MacNoticeBar(text: "Not saved.") {}).fittingSize
        try await view.click(CGPoint(x: 200 + bar.width / 2 - 30, y: 200 - 16 - bar.height / 2))
        await view.until { failure.text == nil }
        XCTAssertNil(failure.text)
    }
}

@MainActor
private final class Failure: ObservableObject {

    @Published var text: String?
}

private struct NoticePage: View {

    @ObservedObject var failure: Failure

    var body: some View {
        Color.gray.macNotice(failure.text) { failure.text = nil }
    }
}
