import AppKit
@testable import MacTasks
import SwiftUI
import XCTest

/// The keys of a list to pick from: its field has the keyboard, and the arrows and Return are about the rows.
@MainActor
final class SearchPickerTests: XCTestCase {

    // MARK: - Properties
    private let owner = Owner()
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 300, height: 240), styleMask: [.titled], backing: .buffered, defer: false
    )

    override func setUp() async throws {
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Picker(owner: owner))
        window.makeKeyAndOrderFront(nil)
        await until { self.window.firstResponder is NSTextView }
    }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Tests
    func testTheArrowsMoveOverTheRowsAndReturnPicksTheOneTheyAreOn() async throws {
        try await press("\u{F701}", code: 125)
        try await press("\u{F701}", code: 125)
        try await press("\r", code: 36)
        await until { !self.owner.picked.isEmpty }
        XCTAssertEqual(owner.picked, ["Garden"])
        // The field keeps the keyboard for the next one.
        await until { self.window.firstResponder is NSTextView }
        try await press("\u{F700}", code: 126)
        try await press("\r", code: 36)
        await until { self.owner.picked.count == 2 }
        XCTAssertEqual(owner.picked, ["Garden", "Flat"])
    }

    func testReturnPicksTheFirstRowThatIsFoundAndNothingBeforeARowIsChosen() async throws {
        try await press("\r", code: 36)
        XCTAssertEqual(owner.picked, [])
        await until { self.window.firstResponder is NSTextView }
        try await press("w", code: 13)
        await until { self.owner.search == "w" }
        try await press("\r", code: 36)
        await until { !self.owner.picked.isEmpty }
        XCTAssertEqual(owner.picked, ["Website"])
    }

    // MARK: - Helpers
    private func press(_ characters: String, code: UInt16) async throws {
        window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        )))
        try await Task.sleep(for: .milliseconds(100))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

// MARK: - Fixture
private struct Project: Identifiable {

    let id: String
}

@MainActor
private final class Owner: ObservableObject {

    @Published var search = ""
    @Published var picked: [String] = []
}

private struct Picker: View {

    @ObservedObject var owner: Owner

    var body: some View {
        SearchPicker(
            search: $owner.search,
            prompt: "Search",
            items: ["Flat", "Garden", "Website"].map(Project.init).filter {
                owner.search.isEmpty || $0.id.lowercased().hasPrefix(owner.search)
            },
            emptyText: Text(verbatim: "Nothing"),
            fieldIdentifier: "field",
            rowIdentifier: \.id,
            isPicked: { _ in false },
            pick: { owner.picked.append($0.id) },
            label: { Text(verbatim: $0.id) }
        )
    }
}
