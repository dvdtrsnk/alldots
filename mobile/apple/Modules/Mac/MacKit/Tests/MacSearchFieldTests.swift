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
        MacSearchField(text: $search.text, prompt: Text(verbatim: "Search"))
            .focused($isFocused)
            .onChange(of: search.isAsked) { isFocused = true }
    }
}
