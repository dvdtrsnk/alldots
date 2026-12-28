import AppKit
import CoreKit
@testable import DesignSystem
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// A window that says what a test wants of it: whether it is the main one and which sheet is over it.
final class StubWindow: NSWindow {

    var isMain = true
    var shownSheet: NSWindow?
    /// How often the keyboard was taken from whatever had it.
    private(set) var resignations = 0
    var resigned: () -> Void = {}

    override var isMainWindow: Bool { isMain }
    override var attachedSheet: NSWindow? { shownSheet }

    override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
        if responder == nil {
            resignations += 1
            resigned()
        }
        return super.makeFirstResponder(responder)
    }
}

/// A test of windows that follow what moved and what was lost, over a scripted stream of both.
@MainActor
class MacFollowTestCase: XCTestCase {

    let lost = ScriptedLostSpaces()
    let models = ScriptedScreenModelFactory()
    private let defaultsSuite = "MacFollowTestCase"
    private(set) lazy var defaults = UserDefaults(suiteName: defaultsSuite) ?? .standard
    private(set) lazy var shell = makeShell()

    override func setUp() async throws {
        defaults.removePersistentDomain(forName: defaultsSuite)
        MacOwnDepartures.shared.clear()
        models.lostSpaces = { [lost] in lost }
    }

    override func tearDown() async throws { MacOwnDepartures.shared.clear() }

    var areas: [any MacAreaPages.Type] { [] }

    private func makeShell() -> MacShellModel {
        MacShellModel(
            pages: MacPageFactory(models: models, areas: areas),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
    }

    func makeWindow(_ destination: MacDestination) -> MacWindowModel {
        MacWindowModel(shell: shell, destination: destination)
    }

    func moved(_ itemId: String, _ from: String?, _ tenant: String?, everything: Bool = false) {
        lost.send(MovedItem(itemId: itemId, from: from, to: tenant, everything: everything))
    }

    /// Marks `page` as being typed in until the token is let go of or released.
    func hold(_ page: MacPageEntry) -> ScreenHoldToken {
        let token = ScreenHoldToken()
        page.hold.mark(token)
        return token
    }

    /// Long enough for several passes over the windows.
    func passes() async throws { try await Task.sleep(for: .milliseconds(600)) }

    @nonobjc
    func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
