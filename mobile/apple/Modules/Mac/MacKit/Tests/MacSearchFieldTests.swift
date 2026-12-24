import AppKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacSearchFieldTests: XCTestCase {

    func testAPageGivesTheFieldTheKeyboardAndTheClearButtonEmptiesItAndKeepsIt() async throws {
        let search = Search()
        let view = ShownView(SearchPage(search: search), size: CGSize(width: 200, height: 60))
        defer { view.close() }
        await view.until { view.textField != nil }
        XCTAssertFalse(view.isTyping)

        search.isAsked = true
        await view.until { view.isTyping }
        XCTAssertTrue(view.isTyping)

        // The clear button is at the trailing end of the field, which is as wide as its place.
        try await view.click(CGPoint(x: 185, y: 30))
        await view.until { search.text.isEmpty }
        XCTAssertEqual(search.text, "")
        await view.until { view.isTyping }
        XCTAssertTrue(view.isTyping)
    }

    func testAClickBesideTheTextStartsTyping() async throws {
        let view = ShownView(SearchPage(search: Search()), size: CGSize(width: 200, height: 60))
        defer { view.close() }
        await view.until { view.textField != nil }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(view.isTyping)
        try await view.click(CGPoint(x: 14, y: 30))
        await view.until { view.isTyping }
        XCTAssertTrue(view.isTyping)
    }
}

/// What the field does for a page, without a window.
@MainActor
final class MacSearchFieldCoordinatorTests: XCTestCase {

    private let coordinator = MacSearchFieldCoordinator()
    private let field = NSSearchField()

    func testAStoreThatAnswersLateDoesNotTakeLettersBack() {
        var sent: [String] = []
        coordinator.onChange = { sent.append($0) }
        for text in ["p", "pl", "plá"] { type(text) }
        XCTAssertEqual(sent, ["p", "pl", "plá"])

        coordinator.show("p", in: field)
        coordinator.show("pl", in: field)
        XCTAssertEqual(field.stringValue, "plá")
        coordinator.show("plá", in: field)
        XCTAssertEqual(field.stringValue, "plá")
    }

    func testAStoreThatAnswersLateDoesNotTakeLettersBackWhenATextWasTypedTwice() {
        for text in ["a", "ab", "a"] { type(text) }
        coordinator.show("a", in: field)
        type("ax")
        for text in ["ab", "a", "ax"] {
            coordinator.show(text, in: field)
            XCTAssertEqual(field.stringValue, "ax", "after \(text)")
        }
        coordinator.show("", in: field)
        XCTAssertEqual(field.stringValue, "")
    }

    func testAPageEmptiesTheFieldAfterAStoreSkippedAnswers() async throws {
        // What the store still tells after "p", an empty field and "p" were typed and the page emptied its text.
        for answers in [["p", ""], [""], []] {
            let coordinator = MacSearchFieldCoordinator()
            let field = NSSearchField()
            for text in ["p", "", "p"] { type(text, into: field, of: coordinator) }
            for text in answers { coordinator.show(text, in: field) }
            for _ in 0..<100 where !field.stringValue.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertEqual(field.stringValue, "", "after \(answers)")
        }
    }

    func testATextOfThePageReplacesWhatWasTyped() {
        type("plan")
        coordinator.show("plan", in: field)
        coordinator.show("", in: field)
        XCTAssertEqual(field.stringValue, "")
        coordinator.show("budget", in: field)
        XCTAssertEqual(field.stringValue, "budget")
    }

    func testReturnSubmitsAndEscapeBelongsToThePlaceAround() {
        var submits = 0
        coordinator.onSubmit = { submits += 1 }
        let around = Around()
        around.addSubview(field)
        field.stringValue = "plan"

        XCTAssertFalse(command(#selector(NSResponder.insertNewline(_:))))
        XCTAssertEqual(submits, 1)
        XCTAssertTrue(command(#selector(NSResponder.cancelOperation(_:))))
        XCTAssertEqual(around.escapes, 1)
        XCTAssertEqual(field.stringValue, "plan")
        XCTAssertEqual(submits, 1)
    }

    private func type(_ text: String) { type(text, into: field, of: coordinator) }

    private func type(_ text: String, into field: NSSearchField, of coordinator: MacSearchFieldCoordinator) {
        field.stringValue = text
        coordinator.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: field))
    }

    private func command(_ selector: Selector) -> Bool {
        coordinator.control(field, textView: NSTextView(), doCommandBy: selector)
    }
}

private final class Around: NSView {

    private(set) var escapes = 0

    override func cancelOperation(_ sender: Any?) { escapes += 1 }
}

/// What a page knows of its search.
@MainActor
private final class Search: ObservableObject {

    @Published var text = "Alldots"
    /// The person pressed the shortcut of the search.
    @Published var isAsked = false
}

private struct SearchPage: View {

    @ObservedObject var search: Search
    @FocusState private var isFocused: Bool

    var body: some View {
        MacSearchField(text: $search.text, prompt: "Search")
            .focused($isFocused)
            .onChange(of: search.isAsked) { isFocused = true }
    }
}
