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

    func testTheFieldTellsWhatIsTypedAndShowsWhatThePageWrites() async throws {
        let (search, view) = await typing()
        defer { view.close() }
        let editor = try XCTUnwrap(view.textField?.currentEditor() as? NSTextView)
        editor.insertText("plan", replacementRange: NSRange(location: 0, length: 7))
        XCTAssertEqual(search.text, "plan")
        for text in ["", "budget"] {
            search.text = text
            await view.until { view.textField?.stringValue == text }
            XCTAssertEqual(view.textField?.stringValue, text)
        }
        XCTAssertTrue(view.isTyping)
    }

    func testAPageThatChangesLeavesACharacterThatIsBeingComposed() async throws {
        let (search, view) = await typing()
        defer { view.close() }
        let editor = try XCTUnwrap(view.textField?.currentEditor() as? NSTextView)
        let end = NSRange(location: NSNotFound, length: 0)
        editor.setSelectedRange(NSRange(location: 7, length: 0))
        editor.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0), replacementRange: end)
        search.prompt = "Results"
        await view.until { view.textField?.placeholderString == "Results" }
        XCTAssertTrue(editor.hasMarkedText())
        editor.insertText("ý", replacementRange: end)
        XCTAssertEqual(view.textField?.stringValue, "Alldotsý")
        XCTAssertEqual(search.text, "Alldotsý")
    }

    /// A page whose field has the keyboard.
    private func typing() async -> (Search, ShownView) {
        let search = Search()
        let view = ShownView(SearchPage(search: search), size: CGSize(width: 200, height: 60))
        await view.until { view.textField != nil }
        search.isAsked = true
        await view.until { view.isTyping }
        return (search, view)
    }
}

/// What the field does for a page, without a window.
@MainActor
final class MacSearchFieldCoordinatorTests: XCTestCase {

    private let coordinator = MacSearchFieldCoordinator()
    private let field = NSSearchField()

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
    @Published var prompt = "Search"
    /// The person pressed the shortcut of the search.
    @Published var isAsked = false
}

private struct SearchPage: View {

    @ObservedObject var search: Search
    @FocusState private var isFocused: Bool

    var body: some View {
        MacSearchField(text: $search.text, prompt: search.prompt)
            .focused($isFocused)
            .onChange(of: search.isAsked) { isFocused = true }
    }
}
