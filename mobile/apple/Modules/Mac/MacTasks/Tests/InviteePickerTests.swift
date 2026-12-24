import AppKit
import CoreKit
import MacKit
import SwiftUI
import XCTest

@testable import MacTasks

/// The keys of the picker of whom to invite: Return is about the row, Return with Command about everybody picked.
@MainActor
final class InviteePickerTests: XCTestCase {

    // MARK: - Properties
    private let model = ScriptedInviteePickerScreenModel(state: InviteePickerState())
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 340, height: 420), styleMask: [.titled], backing: .buffered, defer: false
    )

    override func setUp() async throws {
        let models = ScriptedScreenModelFactory()
        models.inviteePicker = { [model] _ in model }
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: InviteePicker(
            models: models, invitesByMail: false, message: "", cancel: {}, confirm: { _, _ in }
        ))
        window.makeKeyAndOrderFront(nil)
        await until { self.window.firstResponder is NSTextView }
        try await press("e", code: 14)
        await until { self.model.actions == [.search("e")] }
        model.publish(InviteePickerState(
            query: "e",
            phase: .ready,
            rows: [InviteeRow(kind: .personAddress, name: "Eva", address: "eva@example.test")],
            picked: [PickedInvitee(address: "adam@example.test", name: "Adam", personId: nil)],
            canConfirm: true
        ))
        try await Task.sleep(for: .milliseconds(100))
    }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Tests
    func testReturnWithCommandConfirmsOnceAndPicksNobody() async throws {
        try await press("\r", code: 36, modifiers: .command)
        await until { self.model.actions.count > 1 }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.search("e"), .confirm])
    }

    func testReturnPicksTheRowThatIsFoundAndEmptiesTheField() async throws {
        try await press("\r", code: 36)
        await until { self.model.actions.count > 2 }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.search("e"), .toggle(address: "eva@example.test"), .search("")])
    }

    // MARK: - Helpers
    /// Goes through the app like a key of the keyboard: one with Command is offered to the menus first.
    private func press(_ characters: String, code: UInt16, modifiers: NSEvent.ModifierFlags = []) async throws {
        NSApp.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers,
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code
        )))
        try await Task.sleep(for: .milliseconds(100))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}
