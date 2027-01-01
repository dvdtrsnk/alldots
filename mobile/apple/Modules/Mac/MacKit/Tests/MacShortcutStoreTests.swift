import AppKit
import MacKit
import XCTest

@MainActor
final class MacShortcutStoreTests: XCTestCase {

    private let suite = "MacShortcutStoreTests"
    private lazy var defaults = UserDefaults(suiteName: suite) ?? .standard

    override func setUp() async throws { defaults.removePersistentDomain(forName: suite) }

    override func tearDown() async throws { defaults.removePersistentDomain(forName: suite) }

    func testNoTwoCommandsShareTheirDefaultKeys() {
        let keys = MacAppAction.all.compactMap(\.defaultShortcut)
        XCTAssertEqual(keys.count, Set(keys).count)
        XCTAssertTrue(keys.allSatisfy { !MacShortcutStore.isReserved($0) })
    }

    func testNoDefaultTakesTheKeysAPageHasForItsOwnCommands() {
        // A command of a page wins over one of the app, so a default must not use these.
        let arrows = [MacShortcut.leftArrow, MacShortcut.rightArrow, MacShortcut.upArrow, MacShortcut.downArrow]
        let ofPages = arrows.map { MacShortcut($0, [.command, .option]) }
            + ["n", "p", "s"].map { MacShortcut($0, [.command, .option]) }
        XCTAssertEqual(MacAppAction.all.compactMap(\.defaultShortcut).filter(ofPages.contains), [])
    }

    func testChosenKeysAreTakenFromTheirCommandAndKept() {
        let store = MacShortcutStore(defaults: defaults)
        let taken = MacShortcut("d", .command)
        store.set(taken, for: .newTab)
        XCTAssertEqual(store.action(for: taken), .newTab)
        XCTAssertNil(store.shortcut(.pinTab))
        let next = MacShortcutStore(defaults: defaults)
        XCTAssertEqual(next.shortcut(.newTab), taken)
        XCTAssertNil(next.shortcut(.pinTab))
        next.reset(.newTab)
        XCTAssertFalse(next.isChanged(.newTab))
        XCTAssertTrue(next.isChanged(.pinTab))
        next.resetAll()
        XCTAssertEqual(next.shortcut(.pinTab), taken)
        XCTAssertFalse(next.hasChanges)
    }

    func testKeysCanBeTakenAway() {
        let store = MacShortcutStore(defaults: defaults)
        store.set(nil, for: .closeTab)
        XCTAssertNil(MacShortcutStore(defaults: defaults).shortcut(.closeTab))
    }

    func testKeysOfTheSystemAndOfTypingAreRefused() {
        let store = MacShortcutStore(defaults: defaults)
        let refused = [
            MacShortcut("q", .command), MacShortcut("v", .command), MacShortcut("z", [.command, .shift]),
            MacShortcut("k", []), MacShortcut("k", .shift), MacShortcut("k", .option),
            // The keys of the menu items that cannot be changed.
            MacShortcut("m", .command), MacShortcut("h", [.command, .option]),
            MacShortcut("f", [.command, .control]), MacShortcut("/", [.command, .shift]),
            MacShortcut("v", [.command, .option, .shift]), MacShortcut(";", .command), MacShortcut(":", .command)
        ]
        for keys in refused {
            XCTAssertTrue(MacShortcutStore.isReserved(keys), keys.display)
            store.set(keys, for: .newTab)
        }
        XCTAssertFalse(store.hasChanges)
    }
}
