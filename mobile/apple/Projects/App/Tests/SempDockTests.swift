import Combine
import CoreGraphics
import SwiftUI
import XCTest

@testable import Alldots

/// Where the Semp bubble is: docked in Semp's button of the tab bar while that button is shown and on top, floating
/// wherever the tab bar is hidden or covered, gone under an alert; and what the tab view's Semp button selects.
final class SempDockTests: XCTestCase {

    private let slot = CGRect(x: 319, y: 791, width: 62, height: 62)

    // MARK: - State
    func testAShownButtonOnTopDocksTheBubbleInIt() {
        let reading = SempDockReading(slot: slot, slotOnTop: true, alertShown: false)
        XCTAssertEqual(SempDock.state(for: reading), .docked(slot))
        XCTAssertEqual(SempDock.state(for: reading).dock, slot)
    }

    func testAButtonCoveredByAPresentationOrAHiddenTabBarFloatsTheBubble() {
        XCTAssertEqual(SempDock.state(for: SempDockReading(slot: slot, slotOnTop: false, alertShown: false)), .floating)
        XCTAssertEqual(SempDock.state(for: .noTabBar), .floating)
        XCTAssertNil(SempDock.state(for: .noTabBar).dock)
    }

    func testAnAlertHidesTheBubbleWhereverTheTabBarIs() {
        XCTAssertEqual(SempDock.state(for: SempDockReading(slot: slot, slotOnTop: true, alertShown: true)), .hidden)
        XCTAssertEqual(SempDock.state(for: SempDockReading(slot: nil, slotOnTop: false, alertShown: true)), .hidden)
    }

    @MainActor
    func testTheDockPublishesOnlyAChangedState() {
        let dock = SempDock()
        var published: [SempDockState] = []
        let subscription = dock.$state.dropFirst().sink { published.append($0) }
        let docked = SempDockReading(slot: slot, slotOnTop: true, alertShown: false)

        dock.read(docked)
        dock.read(docked)
        dock.read(.noTabBar)

        XCTAssertEqual(published, [.docked(slot), .floating])
        subscription.cancel()
    }

    /// The launch animation covers the button and still has to know where it is.
    @MainActor
    func testTheDockKnowsWhereACoveredButtonIs() {
        let dock = SempDock()

        dock.read(SempDockReading(slot: slot, slotOnTop: false, alertShown: false))
        XCTAssertEqual(dock.slot, slot)
        XCTAssertEqual(dock.state, .floating)

        dock.read(.noTabBar)
        XCTAssertNil(dock.slot)
    }

    /// A new tab bar reports its button before it is laid out, and nothing may go to that place.
    @MainActor
    func testTheSlotIsSettledOnlyOnceItStaysWhereItIs() async {
        let dock = SempDock()
        dock.read(SempDockReading(slot: slot.offsetBy(dx: 0, dy: -12), slotOnTop: false, alertShown: false))
        let settled = Task { await dock.settledSlot(atMost: .seconds(10)) }
        await Task.yield()

        for _ in 0..<3 { dock.read(SempDockReading(slot: slot, slotOnTop: false, alertShown: false)) }

        let found = await settled.value
        XCTAssertEqual(found, slot)
    }

    @MainActor
    func testATabBarWithoutTheButtonHasNoSettledSlot() async {
        let dock = SempDock()
        for _ in 0..<3 { dock.read(.noTabBar) }

        let found = await dock.settledSlot(atMost: .milliseconds(50))
        XCTAssertNil(found)
    }

    // MARK: - Stepping aside
    @MainActor
    func testTheBubbleStepsAsideWhileAnyPresentationShowsAPanel() {
        let dock = SempDock()
        let scene = UUID()
        let sheet = UUID()

        dock.setStepsAside(true, by: scene)
        dock.setStepsAside(true, by: sheet)
        dock.setStepsAside(false, by: scene)
        XCTAssertTrue(dock.stepsAside, "The panel of the sheet still takes the bottom")

        dock.setStepsAside(false, by: sheet)
        XCTAssertFalse(dock.stepsAside)
    }

    @MainActor
    func testReleasingAPresentationThatAskedForNothingChangesNothing() {
        let dock = SempDock()
        dock.setStepsAside(true, by: UUID())

        dock.setStepsAside(false, by: UUID())

        XCTAssertTrue(dock.stepsAside)
    }

    // MARK: - Selection
    @MainActor
    func testSelectingAnAreaSelectsItsTab() {
        var tab = AppTab.overview
        var sempSelected = false
        let chat = SempChatPresenter()
        let selection = SceneTab.selection(
            Binding(get: { tab }, set: { tab = $0 }),
            sempSelected: Binding(get: { sempSelected }, set: { sempSelected = $0 }),
            chat: chat
        )

        selection.wrappedValue = .area(.journal)

        XCTAssertEqual(tab, .journal)
        XCTAssertEqual(selection.wrappedValue, .area(.journal))
        XCTAssertFalse(chat.isPresented)
    }

    @MainActor
    func testSelectingSempsButtonOpensTheChatAndKeepsTheTab() {
        var tab = AppTab.calendar
        var sempSelected = false
        let chat = SempChatPresenter()
        let selection = SceneTab.selection(
            Binding(get: { tab }, set: { tab = $0 }),
            sempSelected: Binding(get: { sempSelected }, set: { sempSelected = $0 }),
            chat: chat
        )

        selection.wrappedValue = .semp

        XCTAssertTrue(chat.isPresented)
        XCTAssertEqual(chat.root, .latest)
        XCTAssertEqual(tab, .calendar)
        XCTAssertEqual(selection.wrappedValue, .semp, "The selection must change for the tab bar to move back")
        sempSelected = false
        XCTAssertEqual(selection.wrappedValue, .area(.calendar))
    }
}
