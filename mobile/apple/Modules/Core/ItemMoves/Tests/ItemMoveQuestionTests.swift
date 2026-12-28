import CoreKit
import SwiftUI
import XCTest

@testable import ItemMoves

@MainActor
final class ItemMoveQuestionTests: XCTestCase {

    func testTheAlertAppearsOnlyWhenTheCallerIsReadyAndShowingOrClosingItAnswersNothing() async throws {
        let asked = Asked(ItemMoveView(preparing: true))
        asked.isReady = false
        let window = try show(AskingView(asked: asked))

        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(presentsAnAlert(window))
        asked.isReady = true
        try await wait { self.presentsAnAlert(window) }
        asked.isReady = false
        try await wait { !self.presentsAnAlert(window) }
        XCTAssertEqual(asked.answers, [])
    }

    func testAMoveWithNothingToSayShowsNoAlert() async throws {
        let asked = Asked(ItemMoveView(working: true, preparing: true))
        let window = try show(AskingView(asked: asked))

        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(presentsAnAlert(window))
        XCTAssertEqual(asked.answers, [])
    }

    // MARK: - Helpers
    private func wait(until holds: () -> Bool) async throws {
        for _ in 0..<100 where !holds() {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(holds())
    }

    #if canImport(UIKit)
    private func show(_ view: some View) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        window.layoutIfNeeded()
        return window
    }

    private func presentsAnAlert(_ window: UIWindow) -> Bool {
        window.rootViewController?.presentedViewController is UIAlertController
    }
    #else
    private func show(_ view: some View) throws -> NSWindow {
        let window = NSWindow(contentViewController: NSHostingController(rootView: view))
        window.isReleasedWhenClosed = false
        window.orderFront(nil)
        return window
    }

    private func presentsAnAlert(_ window: NSWindow) -> Bool {
        window.attachedSheet != nil
    }
    #endif
}

@MainActor
private final class Asked: ObservableObject {

    let move: ItemMoveView
    @Published var isReady = true
    var answers: [String] = []

    init(_ move: ItemMoveView) {
        self.move = move
    }
}

private struct AskingView: View {

    @ObservedObject var asked: Asked

    var body: some View {
        Text(verbatim: "Item")
            .itemMoveQuestion(
                asked.move,
                isReady: asked.isReady,
                confirm: { asked.answers.append("confirm") },
                dismiss: { asked.answers.append("dismiss") }
            )
    }
}
