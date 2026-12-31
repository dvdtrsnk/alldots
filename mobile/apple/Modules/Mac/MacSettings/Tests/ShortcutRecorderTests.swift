import AppKit
import MacKit
@testable import MacSettings
import XCTest

@MainActor
final class ShortcutRecorderTests: XCTestCase {

    private let suite = "ShortcutRecorderTests"
    private lazy var defaults = UserDefaults(suiteName: suite) ?? .standard
    private lazy var store = MacShortcutStore(defaults: defaults)
    private let recorder = ShortcutRecorder()

    override func setUp() async throws { defaults.removePersistentDomain(forName: suite) }

    override func tearDown() async throws {
        recorder.stop()
        defaults.removePersistentDomain(forName: suite)
    }

    func testThePressedKeysBecomeThoseOfTheCommandAndTheirOwnerIsNamed() throws {
        recorder.start(.newTab, in: store, window: nil)
        XCTAssertTrue(recorder.takes(try key(2, "d", .command), in: store))
        XCTAssertEqual(store.shortcut(.newTab), MacShortcut("d", .command))
        XCTAssertEqual(recorder.note, .took(.newTab, from: .pinTab))
        XCTAssertNil(recorder.action)
    }

    func testEscapeKeepsTheKeysDeleteRemovesThemAndReservedOnesAreRefused() throws {
        recorder.start(.newTab, in: store, window: nil)
        XCTAssertTrue(recorder.takes(try key(12, "q", .command), in: store))
        XCTAssertEqual(recorder.note, .reserved(.newTab))
        XCTAssertEqual(recorder.action, .newTab)
        XCTAssertTrue(recorder.takes(try key(53, "\u{1B}", []), in: store))
        XCTAssertNil(recorder.action)
        XCTAssertFalse(store.hasChanges)
        recorder.start(.newTab, in: store, window: nil)
        XCTAssertTrue(recorder.takes(try key(51, "\u{7F}", []), in: store))
        XCTAssertNil(store.shortcut(.newTab))
        XCTAssertFalse(recorder.takes(try key(2, "d", .command), in: store), "Nothing is recorded any more")
    }

    func testEveryCommandHasItsNameInTheSettings() {
        let unnamed = MacAppAction.all.filter { ShortcutsPage.title(of: $0).hasPrefix("shortcuts.action.") }
        XCTAssertEqual(unnamed, [])
    }

    private func key(_ code: UInt16, _ characters: String, _ flags: NSEvent.ModifierFlags) throws -> NSEvent {
        try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        ))
    }
}
