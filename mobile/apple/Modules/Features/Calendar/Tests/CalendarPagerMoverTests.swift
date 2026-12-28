#if os(iOS)
import SwiftUI
import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarPagerMoverTests: XCTestCase {

    // MARK: - Types
    private struct Linear: CalendarPageCurve {

        let duration: TimeInterval

        func progress(at time: TimeInterval) -> Double? {
            time < duration ? time / duration : nil
        }
    }

    // MARK: - Tests
    func testTheCompletionOfAReplacedMoveDoesNotEndTheMoveThatReplacedIt() async throws {
        // A window of the app's scene is drawn, so the animations of its layers run for their whole duration.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 320, height: 480)
        defer { window.isHidden = true }
        let scrollView = UIScrollView(frame: window.bounds)
        scrollView.contentSize = CGSize(width: 3200, height: 480)
        window.addSubview(scrollView)
        window.makeKeyAndVisible()
        let mover = CalendarPagerMover()
        mover.attach(scrollView)
        var firstEnded = 0
        var secondEnded = 0

        mover.play(from: 0, to: 320, along: Linear(duration: 1)) { firstEnded += 1 }
        mover.play(from: 0, to: 640, along: Linear(duration: 1)) { secondEnded += 1 }
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(firstEnded, 0)
        XCTAssertEqual(secondEnded, 0, "The second move is still under way")
        for _ in 0..<300 where secondEnded == 0 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(secondEnded, 1)
        XCTAssertEqual(firstEnded, 0)
    }
}
#endif
