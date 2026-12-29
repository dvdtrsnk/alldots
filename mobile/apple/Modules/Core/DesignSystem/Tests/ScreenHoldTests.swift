import SwiftUI
import XCTest

@testable import DesignSystem

@MainActor
final class ScreenHoldTests: XCTestCase {

    func testAScreenIsHeldWhileOneOfTwoHoldsItAndNotAfterBothLetGo() {
        let hold = ScreenHold()
        let first = ScreenHoldToken()
        let second = ScreenHoldToken()

        XCTAssertFalse(hold.isHeld)
        hold.mark(first)
        hold.mark(second)
        hold.release(first)
        XCTAssertTrue(hold.isHeld)
        hold.release(second)
        XCTAssertFalse(hold.isHeld)
        XCTAssertEqual(hold.changes, 4)
    }

    func testATokenWhoseViewIsGoneHoldsNothing() {
        let hold = ScreenHold()
        var token: ScreenHoldToken? = ScreenHoldToken()
        token.map(hold.mark)

        XCTAssertTrue(hold.isHeld)
        token = nil
        XCTAssertFalse(hold.isHeld)
    }

    func testAViewHoldsTheScreenOfItsEnvironmentAndLetsItGoWithItsText() async throws {
        let hold = ScreenHold()
        let typed = Typed()
        let shown = try show(TypedView(typed: typed).environment(\.screenHold, hold))

        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(hold.isHeld)
        typed.text = "Plan"
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(hold.isHeld)
        typed.text = ""
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(hold.isHeld)
        withExtendedLifetime(shown) {}
    }

    func testAViewWithoutAHoldInItsEnvironmentDoesNothing() async throws {
        let hold = ScreenHold()
        let typed = Typed()
        typed.text = "Plan"
        let shown = try show(TypedView(typed: typed))

        try await Task.sleep(for: .milliseconds(100))
        typed.text = ""
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(hold.changes, 0)
        withExtendedLifetime(shown) {}
    }

    func testAViewTellsOfTheWriteOfItsScreenAsItIsRead() async throws {
        let hold = ScreenHold()
        let typed = Typed()
        let shown = try show(
            Text(verbatim: "Plan").tellsScreenWrites { !typed.text.isEmpty }.environment(\.screenHold, hold)
        )

        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(hold.isWriting)
        typed.text = "Plan"
        XCTAssertTrue(hold.isWriting)
        typed.text = ""
        XCTAssertFalse(hold.isWriting)
        withExtendedLifetime(shown) {}
    }

    // MARK: - Helpers
    #if canImport(UIKit)
    private func show(_ view: some View) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        window.layoutIfNeeded()
        return window
    }
    #else
    private func show(_ view: some View) throws -> NSWindow {
        let window = NSWindow(contentViewController: NSHostingController(rootView: view))
        window.isReleasedWhenClosed = false
        window.orderFront(nil)
        return window
    }
    #endif
}

@MainActor
private final class Typed: ObservableObject {

    @Published var text = ""
}

private struct TypedView: View {

    @ObservedObject var typed: Typed

    var body: some View {
        Text(typed.text).holdsScreen(!typed.text.isEmpty)
    }
}
