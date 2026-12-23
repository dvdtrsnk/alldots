@testable import AlldotsMac
import AppKit
import MacKit
import XCTest

@MainActor
final class MacMenuTests: XCTestCase {

    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: .titled, backing: .buffered, defer: true
    )

    func testAKeyThatWritesIsTheTextsWhileThePersonWritesInOne() {
        let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 100, height: 100))
        window.isReleasedWhenClosed = false
        window.contentView = text
        let delete = MacShortcut(MacShortcut.delete)
        XCTAssertNil(MacTextKeys.text(taking: delete, in: window))
        window.makeFirstResponder(text)
        XCTAssertTrue(MacTextKeys.text(taking: delete, in: window) === text)
        XCTAssertNil(MacTextKeys.text(taking: MacShortcut("r"), in: window))
        text.isEditable = false
        XCTAssertNil(MacTextKeys.text(taking: delete, in: window))
    }

    func testTheMenuBarIsRebuiltAtOnceButNotUnderAnOpenMenu() async {
        let menu = NSMenu()
        var builds = 0
        let turn = MacMenuTurn(menu: menu) { builds += 1 }
        turn.request()
        XCTAssertEqual(builds, 1)
        NotificationCenter.default.post(name: NSMenu.didBeginTrackingNotification, object: menu)
        turn.request()
        turn.request()
        XCTAssertEqual(builds, 1, "An open menu keeps its items")
        NotificationCenter.default.post(name: NSMenu.didEndTrackingNotification, object: menu)
        let next = expectation(description: "the next turn of the run loop")
        DispatchQueue.main.async { next.fulfill() }
        await fulfillment(of: [next], timeout: 5)
        XCTAssertEqual(builds, 2, "Requests made meanwhile are one rebuild")
    }

    func testTheShortcutsAreReadFromTheMenus() {
        let submenu = NSMenu(title: "File")
        submenu.addItem(NSMenuItem(title: "New Tab", action: nil, keyEquivalent: "t"))
        submenu.addItem(NSMenuItem(title: "Plain", action: nil, keyEquivalent: ""))
        let menu = NSMenu()
        for submenu in [submenu, NSMenu(title: "Empty")] {
            let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
            item.submenu = submenu
            menu.addItem(item)
        }
        let sections = MacShortcutsWindow.sections(of: menu)
        XCTAssertEqual(sections.map(\.title), ["File"])
        XCTAssertEqual(sections.first?.rows.map(\.keys), ["⌘T"])
    }
}
