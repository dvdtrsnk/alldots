@testable import AlldotsMac
import AppKit
import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// The menu bar over a window of someone who is signed in.
@MainActor
final class MacMainMenuTests: XCTestCase {

    // MARK: - Properties
    private let defaults = UserDefaults(suiteName: "MacMainMenuTests") ?? .standard
    private var windows: MacWindows?

    // MARK: - XCTestCase
    override func tearDown() async throws {
        NSApp.windows.filter { $0.delegate === windows }.forEach { $0.close() }
        windows = nil
        defaults.removePersistentDomain(forName: "MacMainMenuTests")
    }

    // MARK: - Keys by place
    func testAKeyIsReadByItsPlaceWhateverTheKeyboardWritesThere() async throws {
        let (menu, model) = try await open()
        model.open(.habits)
        XCTAssertTrue(menu.takes(try key(33, "ú", .command), in: model))
        XCTAssertTrue(model.canGoForward)
        XCTAssertTrue(menu.takes(try key(30, ")", .command), in: model))
        XCTAssertFalse(model.canGoForward)

        model.newTab(.trash)
        XCTAssertTrue(menu.takes(try key(18, "+", .command), in: model))
        XCTAssertEqual(model.pageContext.destination, .habits)
        XCTAssertTrue(menu.takes(try key(48, "\t", .control), in: model))
        XCTAssertEqual(model.pageContext.destination, .trash)
        XCTAssertTrue(menu.takes(try key(33, "/", [.command, .shift]), in: model))
        XCTAssertEqual(model.pageContext.destination, .habits)

        XCTAssertFalse(menu.takes(try key(33, "ú", []), in: model))
        XCTAssertFalse(menu.takes(try key(0, "a", .command), in: model))
        model.toggleSearch()
        XCTAssertFalse(menu.takes(try key(33, "ú", .command), in: model), "A panel covers the page")
    }

    func testEveryCommandWhoseKeysCanBeChosenDoesSomething() async throws {
        let (menu, model) = try await open()
        let done = Set(MacMainMenu.windowCommands.keys).union(menu.appCommands(model).keys)
        XCTAssertEqual(MacAppAction.all.filter { !$0.isNumbered && !done.contains($0) }, [])
    }

    // MARK: - Commands of the page
    func testACommandOfThePageTakesTheKeysFromTheItemOfTheApp() async throws {
        let (menu, model) = try await open()
        XCTAssertEqual(items(of: menu, "[", .command).count, 1)
        model.pageContext.setCommands(
            [MacCommand("outdent", title: "Outdent", shortcut: MacShortcut("[")) {}], owner: UUID()
        )
        try await eventually { self.items(of: menu, "[", .command).map(\.title) == ["Outdent"] }
        XCTAssertFalse(menu.takes(try key(33, "ú", .command), in: model))
        model.toggleSearch()
        try await eventually { self.items(of: menu, "[", .command).map(\.title) != ["Outdent"] }
    }

    func testTheWindowMenuOffersTheCommandsOfTheTabInFront() async throws {
        let (menu, model) = try await open()
        let offered = { menu.menu.items.compactMap(\.submenu).flatMap(\.items).compactMap(\.submenu) }
        let tab = try XCTUnwrap(offered().first { $0.items.count == MacTabCommand.Kind.allCases.count + 1 })
        let duplicate = try XCTUnwrap(tab.items.firstIndex(where: \.isSeparatorItem)) + 1
        tab.performActionForItem(at: duplicate)
        XCTAssertEqual(model.tabCount, 2)
    }

    // MARK: - Helpers
    private func open() async throws -> (MacMainMenu, MacWindowModel) {
        let user = SessionUser(email: "a@b.cz", role: "owner", serverUrl: "https://alldots.example.cz")
        let session = ScriptedSessionScreenModel(state: .signedIn(user))
        let models = ScriptedScreenModelFactory()
        models.session = { session }
        let service = ServiceDouble()
        let composition = MacAppComposition(
            models: models,
            notifications: MacNotifications(
                service: service, preferences: service, center: CenterDouble(), defaults: defaults
            ),
            defaults: defaults,
            openWork: MacOpenWork()
        )
        let windows = MacWindows(composition: composition, defaults: defaults)
        self.windows = windows
        composition.start()
        windows.open()
        try await eventually { windows.active != nil }
        return (MacMainMenu(windows: windows, composition: composition), try XCTUnwrap(windows.active))
    }

    private func items(of menu: MacMainMenu, _ key: String, _ modifiers: NSEvent.ModifierFlags) -> [NSMenuItem] {
        menu.menu.items.compactMap(\.submenu).flatMap(\.items)
            .filter { $0.keyEquivalent == key && $0.keyEquivalentModifierMask == modifiers }
    }

    private func key(_ code: UInt16, _ characters: String, _ flags: NSEvent.ModifierFlags) throws -> NSEvent {
        try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        ))
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
