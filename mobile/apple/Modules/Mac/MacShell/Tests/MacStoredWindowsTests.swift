import CoreKit
@testable import DesignSystem
import Foundation
import MacKit
@testable import MacShell
import XCTest

/// What a loss, a gone item and a move do to the windows stored for the next opening, while none is open.
@MainActor
final class MacStoredWindowsTests: MacFollowTestCase {

    private let project = MacDestination.project(id: "p", spaceId: "s")
    private let note = MacDestination.note(itemId: "n", spaceId: "s")
    private let other = MacDestination.note(itemId: "o", spaceId: "t")

    private var stored: MacStoredWindows { MacStoredWindows(defaults: defaults) }

    // MARK: - Lost
    func testAfterALossNoPageAndNoNameOfTheProjectIsLeftAnywhereInAStoredWindow() async throws {
        let list = MacDestination.tasks(TasksStart(projectId: "p"))
        let window = named(.inbox, "Inbox")
        show(project, "Cottage", in: window)
        show(other, "Garden", in: window)
        window.goBack()
        window.newTab(list)
        window.current.context.describe(title: "Cottage tasks", icon: nil)
        show(.habits, "Habits", in: window)
        window.open(note, .peek)
        window.newTab(note)
        window.current.context.describe(title: "Cottage note", icon: nil)
        close(window)
        // Only the stored window tells which project the list is of.
        shell.recents.clear()

        lost.send("s")
        try await wait { !text.contains("Cottage") }

        let tabs = try XCTUnwrap(stored.read().first).tabs
        XCTAssertEqual(stored.read().count, 1)
        XCTAssertEqual(tabs.map { $0.pages.map(\.destination) }, [[.inbox, other], [.habits]])
        XCTAssertEqual(tabs.map { $0.pages.map(\.title) }, [["Inbox", "Garden"], ["Habits"]])
        XCTAssertEqual(tabs.map(\.index), [0, 0])
        XCTAssertEqual(tabs.map(\.peek), [nil, nil])
    }

    func testAWindowWithoutATabLeftDoesNotComeBackAndTheOthersDo() async throws {
        close(named(project, "Cottage"), named(.habits, "Habits"))

        lost.send("s")
        try await wait { stored.read().count == 1 }
        XCTAssertEqual(stored.read().flatMap(\.destinations), [.habits])

        close(named(.project(id: "q", spaceId: "t"), "Garden"))
        lost.send("t")
        try await wait { defaults.data(forKey: Self.key) == nil }
    }

    func testAPageInAnotherPaneInAWorkspaceBehindAndInAPeekIsReachedToo() async throws {
        for change in Change.allCases {
            let window = named(change.page, "Cottage")
            window.newWorkspace()
            window.open(.habits)
            window.open(change.page, .peek)
            window.addSplit()
            show(change.page, "Cottage", in: window)
            XCTAssertEqual(window.workspaces.map(\.panes.count), [1, 2], "\(change)")
            close(window)
            XCTAssertEqual(pages(of: change.page).count, 3, "\(change)")

            change.send(to: lost)
            try await wait { !text.contains(change == .moved ? "\"s\"" : "Cottage") }

            XCTAssertEqual(pages(of: change.page).count, change == .gone ? 3 : 0, "\(change)")
            XCTAssertEqual(pages(of: .note(itemId: "n")).count, change == .moved ? 3 : 0, "\(change)")
            XCTAssertEqual(text.contains("Cottage"), change == .moved, "\(change)")
            XCTAssertEqual(pages(of: .habits).count, 1, "\(change)")
        }
    }

    // MARK: - Gone
    func testAGoneItemThatOnlyAStoredWindowNamesIsToldAndKeepsItsPageWithoutATitle() async throws {
        let window = named(note, "Secret")
        show(other, "Kept", in: window)
        window.newTab(note)
        window.current.context.describe(title: "Secret", icon: nil)
        close(window)
        shell.recents.clear()
        let item = SpaceItem(spaceId: "s", itemId: "n")
        XCTAssertEqual(lost.namedItems, [item, SpaceItem(spaceId: "t", itemId: "o")])

        lost.send(item)
        try await wait { !text.contains("Secret") }

        let tabs = try XCTUnwrap(stored.read().first).tabs
        XCTAssertEqual(tabs.map { $0.pages.map(\.destination) }, [[note, other], [note]])
        XCTAssertEqual(tabs.map { $0.pages.map(\.title) }, [[nil, "Kept"], [nil]])
        XCTAssertEqual(lost.namedItems, [SpaceItem(spaceId: "t", itemId: "o")])
    }

    func testSigningOutWithoutAWindowLeavesNoNameKept() {
        close(named(note, "Secret"))
        XCTAssertEqual(lost.namedItems, [SpaceItem(spaceId: "s", itemId: "n")])

        shell.forgetPerson()

        XCTAssertEqual(lost.namedItems, [])
        XCTAssertEqual(text, "")
    }

    // MARK: - Moved
    func testAMovedPageIsInItsNewPlaceUnderItsOldName() async throws {
        let window = named(.note(itemId: "n", trail: ["Above"]), "Trip")
        show(.note(itemId: "m"), "Mine", in: window)
        show(.note(itemId: "n"), "Trip", in: window)
        close(window)
        shell.recents.clear()

        moved("n", nil, "s")
        try await wait { pages(of: note).count == 2 }

        let tab = try XCTUnwrap(stored.read().first?.tabs.first)
        XCTAssertEqual(tab.pages.map(\.destination), [note, .note(itemId: "m"), note])
        XCTAssertEqual(tab.pages.map(\.title), ["Trip", "Mine", "Trip"])
        XCTAssertEqual(tab.index, 2)
        // The name is now one of an item of the space.
        XCTAssertTrue(lost.namedItems.contains(SpaceItem(spaceId: "s", itemId: "n")))
    }

    func testAMoveThatWaitsForATypedPageIsDoneToTheWindowThatClosesBeforeIt() async throws {
        let window = named(.note(itemId: "n"), "Trip")
        let token = hold(window.current)
        moved("n", nil, "s")
        try await passes()
        XCTAssertEqual(window.current.destination, .note(itemId: "n"))

        close(window)

        XCTAssertEqual(stored.read().flatMap(\.destinations), [note])
        try await passes()
        XCTAssertEqual(stored.read().flatMap(\.destinations), [note])
        withExtendedLifetime(token) {}
    }

    func testWhileAWindowIsOpenTheStoredOnesAreLeftToIt() async throws {
        let open = named(project, "Cottage")
        shell.store([open.snapshot])

        lost.send("s")
        try await wait { open.current.destination == .start }

        XCTAssertEqual(stored.read().flatMap(\.destinations), [project])
    }

    // MARK: - Names of the pages above
    func testNamesAboveASharedNoteAreGoneOnceTheWindowsAndTheRecentsWereRead() throws {
        let above = MacDestination.note(itemId: "n", trail: ["Cottage"], spaceId: "s")
        let twice = MacDestination.note(itemId: "n", trail: ["Cottage", "Plans"], spaceId: "s")
        let own = MacDestination.note(itemId: "m", trail: ["Mine"])
        let window = window(above)
        window.open(own)
        window.open(above, .peek)
        stored.store([window.snapshot])
        let visited = [above, twice, own].map { MacRecents.Page(destination: $0, title: "Trip", icon: nil) }
        defaults.set(try JSONEncoder().encode(MacLossyList(values: visited)), forKey: "macRecents")
        XCTAssertTrue(text.contains("Cottage"))

        XCTAssertEqual(stored.read().flatMap(\.destinations), [note, own, note])
        XCTAssertEqual(MacRecents(defaults: defaults).pages.map(\.destination), [note, own])

        XCTAssertFalse(text.contains("Cottage"))
        XCTAssertTrue(text.contains("Mine"))
        let recents = String(data: try XCTUnwrap(defaults.data(forKey: "macRecents")), encoding: .utf8)
        XCTAssertEqual(recents?.contains("Cottage"), false)
        XCTAssertEqual(recents?.contains("Mine"), true)
    }

    func testANoteMovedIntoASharedProjectHasNoNamesAboveItAndOneThatCameBackIsNotMadeAnew() async throws {
        let own = MacDestination.note(itemId: "n", trail: ["Mine"])
        let window = makeWindow(own)
        let page = window.current
        let token = hold(page)
        moved("n", nil, "s")
        moved("n", "s", nil)
        page.hold.release(token)
        try await passes()
        XCTAssertIdentical(window.current, page)
        XCTAssertEqual(window.current.destination, own)

        moved("n", nil, "s")
        try await wait { window.current.destination == note }
        XCTAssertEqual(shell.recents.pages.map(\.destination), [note])
    }

    // MARK: - Values
    private static let key = "macWindows"

    /// What can happen to the note "n" of the space "s".
    private enum Change: CaseIterable {

        case lost, gone, moved

        var page: MacDestination { .note(itemId: "n", spaceId: "s") }

        @MainActor
        func send(to spaces: ScriptedLostSpaces) {
            switch self {
            case .lost: spaces.send("s")
            case .gone: spaces.send(SpaceItem(spaceId: "s", itemId: "n"))
            case .moved: spaces.send(MovedItem(itemId: "n", from: "s", to: nil, everything: false))
            }
        }
    }

    private func named(_ destination: MacDestination, _ title: String) -> MacWindowModel {
        let window = makeWindow(destination)
        window.current.context.describe(title: title, icon: nil)
        return window
    }

    private func show(_ destination: MacDestination, _ title: String, in window: MacWindowModel) {
        window.open(destination)
        window.current.context.describe(title: title, icon: nil)
    }

    /// Stores the windows and closes them, as the app does when the last one closes.
    private func close(_ windows: MacWindowModel...) {
        shell.store(windows.map(\.snapshot))
        windows.forEach { $0.retire() }
    }

    private func pages(of destination: MacDestination) -> [MacDestination] {
        stored.read().flatMap(\.destinations).filter { $0 == destination }
    }

    /// The stored windows as they lie in the defaults.
    private var text: String {
        defaults.data(forKey: Self.key).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
}
