import AppKit
@testable import MacKit
import XCTest

@MainActor
final class MacVimControllerTests: XCTestCase {

    private let suite = "MacVimControllerTests"
    private var window: NSWindow!
    private var controller: MacVimController!

    override func setUp() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.set(true, forKey: MacVimSettings.key)
        controller = MacVimController(defaults: defaults)
        controller.start()
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
    }

    override func tearDown() async throws {
        UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
        window.close()
    }

    func testNothingOfAPasswordReachesTheModeOrTheClipboard() throws {
        let field = add(NSSecureTextField(string: "secret"))
        window.makeFirstResponder(field)
        NSPasteboard.general.clearContents()
        let count = NSPasteboard.general.changeCount
        for character in ["y", "y", "d", "d", "x"] {
            XCTAssertFalse(try press(character, keyCode: 0), "\(character) is the field's to read")
        }
        XCTAssertEqual(NSPasteboard.general.changeCount, count)
        XCTAssertEqual(field.stringValue, "secret")
    }

    func testEveryFieldIsEnteredToBeTypedInto() throws {
        let first = add(NSTextField(string: "one"))
        let second = add(NSTextField(string: "two"))
        window.makeFirstResponder(first)
        XCTAssertTrue(try press("\u{1B}", keyCode: 53), "Escape leaves insert mode")
        XCTAssertTrue(try press("x", keyCode: 7), "normal mode takes the key")
        window.makeFirstResponder(second)
        XCTAssertFalse(try press("d", keyCode: 2), "the second field is typed into")
    }

    func testReturnEndsASearchInAFieldOfOneLineAndIsTheFieldsOtherwise() throws {
        let field = add(NSTextField(string: "one two"))
        window.makeFirstResponder(field)
        let editor = try XCTUnwrap(window.firstResponder as? NSTextView)
        XCTAssertTrue(try press("\u{1B}", keyCode: 53))
        XCTAssertFalse(try press("\r", keyCode: 36), "the field is confirmed with it")
        for (character, keyCode) in [("0", 29), ("/", 44), ("t", 17), ("w", 13)] as [(String, UInt16)] {
            XCTAssertTrue(try press(character, keyCode: keyCode))
        }
        XCTAssertTrue(try press("\r", keyCode: 36), "the search is run with it")
        XCTAssertEqual(editor.selectedRange(), NSRange(location: 4, length: 0))
        XCTAssertFalse(try press("\r", keyCode: 36), "the search is over")
    }

    private func add<Field: NSTextField>(_ field: Field) -> Field {
        let row = window.contentView?.subviews.count ?? 0
        field.frame = NSRect(x: 10, y: row * 40 + 10, width: 200, height: 24)
        window.contentView?.addSubview(field)
        return field
    }

    private func press(_ characters: String, keyCode: UInt16) throws -> Bool {
        let event = try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
            context: nil, characters: characters, charactersIgnoringModifiers: characters, isARepeat: false,
            keyCode: keyCode
        ))
        // Without its window the event would be read for whatever window the test host shows.
        XCTAssertIdentical(event.window, window)
        XCTAssertTrue(window.firstResponder is NSTextView, "a field has the keyboard")
        return controller.handle(event)
    }
}
