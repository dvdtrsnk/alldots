import AppKit
import CoreKit
@testable import MacTasks
import SwiftUI
import XCTest

/// The search for a project over a store that answers a letter after the next one is typed.
@MainActor
final class DetailsProjectPickerTests: XCTestCase {

    // MARK: - Properties
    private let details = Details()
    private var window: NSWindow!

    override func setUp() async throws { await show(Page(details: details)) }

    override func tearDown() async throws {
        window?.contentView = nil
        window?.close()
        window = nil
    }

    // MARK: - Tests
    func testFastTypingKeepsEveryLetterAndTheLastTextIsSearched() async throws {
        try press("p", code: 35)
        try press("l", code: 37)
        await until { self.details.searches.last == "pl" }
        XCTAssertEqual(details.searches.last, "pl")
        for answer in ["p", "pl"] {
            details.answer(answer)
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(typed, "pl", "after \(answer)")
        }
        details.isShown = false
        await until { self.details.searches.last == "" }
        XCTAssertEqual(details.searches.last, "")
    }

    func testReturnPicksTheFirstProjectOfTheAnswerAndNoneOfAnEarlierOne() async throws {
        try press("p", code: 35)
        try press("l", code: 37)
        details.answer("pl", projects: ["Plan"])
        try await Task.sleep(for: .milliseconds(50))
        try press("\u{7F}", code: 51)
        await until { self.details.searches.last == "p" }
        try press("\r", code: 36)
        XCTAssertEqual(details.picked, [])
        details.answer("p", projects: ["Paris", "Plan"])
        await until { self.window.firstResponder is NSTextView }
        try await Task.sleep(for: .milliseconds(50))
        try press("\r", code: 36)
        XCTAssertEqual(details.picked, [.selectProject("Paris")])
    }

    func testWhatIsTypedStaysWhileTheProjectsAreLoadedAgain() async throws {
        try press("p", code: 35)
        details.answer("p")
        try await Task.sleep(for: .milliseconds(50))
        details.state = ItemDetailsState(choices: .loading, projectSearch: "p")
        await until { !(self.window.firstResponder is NSTextView) }
        details.answer("p")
        await until { self.window.firstResponder is NSTextView }
        XCTAssertEqual(typed, "p")
    }

    // MARK: - Helpers
    private func show(_ view: some View) async {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 340, height: 420), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.makeKeyAndOrderFront(nil)
        await until { self.window.firstResponder is NSTextView }
    }

    private var typed: String? { (window.firstResponder as? NSTextView)?.string }

    private func press(_ characters: String, code: UInt16) throws {
        window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        )))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// What the store of the details tells, when the test says so.
@MainActor
private final class Details: ObservableObject {

    @Published var state = ItemDetailsState(choices: .ready)
    @Published var isShown = true
    var sent: [ItemDetailsAction] = []

    var searches: [String] {
        sent.compactMap { if case .searchProjects(let text) = $0 { text } else { nil } }
    }

    var picked: [ItemDetailsAction] {
        sent.filter { if case .selectProject = $0 { true } else { false } }
    }

    func answer(_ search: String, projects: [String] = []) {
        state = ItemDetailsState(
            choices: .ready,
            projectChoices: projects.map { ProjectRef(id: $0, title: $0) },
            projectSearch: search
        )
    }
}

private struct Page: View {

    @ObservedObject var details: Details

    var body: some View {
        if details.isShown {
            DetailsProjectPicker(state: details.state, send: { details.sent.append($0) }, done: {})
        }
    }
}
