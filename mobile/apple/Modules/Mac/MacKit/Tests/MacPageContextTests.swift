import CoreKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacPageContextTests: XCTestCase {

    func testATabIsCalledByTheKindOfItsPageUntilThePageTellsItsTitle() {
        let context = MacPageContext(destination: .project(id: "p"), placement: .tab)
        XCTAssertEqual(context.displayTitle, "Project")
        context.describe(title: "Alldots", icon: MacPageIcon(symbol: "star"))
        XCTAssertEqual(context.displayTitle, "Alldots")
        context.describe(title: "Alldots 2", icon: nil)
        XCTAssertEqual(context.displayIcon, MacPageIcon(symbol: "star"))
    }

    func testAPageThatDoesNotKnowItsTitleYetKeepsTheOneItWasRestoredWith() {
        let context = MacPageContext(destination: .project(id: "p"), placement: .tab, title: "Alldots")
        context.describe(title: nil, icon: nil)
        XCTAssertEqual(context.title, "Alldots")
        context.describe(title: "Project", icon: nil)
        XCTAssertNil(context.title)
        context.describe(title: "Alldots", icon: nil)
        context.move(to: .project(id: "q"))
        context.describe(title: nil, icon: nil)
        XCTAssertNil(context.title)
    }

    func testAPageThatMovesIsRestoredWhereItIsAndKeepsItsTitle() {
        let context = MacPageContext(destination: .semp(), placement: .tab)
        context.describe(title: "Plan", icon: nil)
        context.move(to: .semp(.thread(id: "t")))
        XCTAssertEqual(context.destination, .semp(.thread(id: "t")))
        XCTAssertEqual(context.displayTitle, "Plan")
    }

    func testTheMenuIsTouchedOnlyWhenACommandLooksDifferent() {
        let context = MacPageContext(destination: .habits, placement: .tab)
        var changes = 0
        let watching = context.$commands.dropFirst().sink { _ in changes += 1 }
        defer { watching.cancel() }
        let command = { (title: String) in MacCommand("today", title: title, shortcut: MacShortcut("t")) {} }
        let view = UUID()
        context.setCommands([command("Today")], owner: view)
        context.setCommands([command("Today")], owner: view)
        XCTAssertEqual(changes, 1)
        context.setCommands([command("Tomorrow")], owner: view)
        XCTAssertEqual(changes, 2)
    }

    func testAPageMadeAnewReplacesTheCommandsOfTheOneBeforeAndTheOldViewTakesNoneOfThemAway() {
        let context = MacPageContext(destination: .habits, placement: .tab)
        let (old, new) = (UUID(), UUID())
        var ran: [String] = []
        let command = { (view: String) in MacCommand("today", title: "Today") { ran.append(view) } }
        context.setCommands([command("old")], owner: old)
        context.setCommands([command("new")], owner: new)
        context.commands.first?.action()
        XCTAssertEqual(ran, ["new"])
        context.removeCommands(owner: old)
        XCTAssertEqual(context.commands.count, 1)
        context.removeCommands(owner: new)
        XCTAssertTrue(context.commands.isEmpty)
    }

    func testAPageThatLeavesTheWindowTakesItsCommandsWithItAndIsLetGo() async throws {
        let context = MacPageContext(destination: .habits, placement: .tab)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 200), styleMask: .titled,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        weak var model: Model?
        try await { @MainActor in
            let made = Model()
            model = made
            let page = CommandPage(model: made).environment(\.macPageContext, context)
            window.contentView = NSHostingView(rootView: page)
            window.orderFrontRegardless()
            try await self.wait { !context.commands.isEmpty }
        }()
        window.contentView = nil
        try await wait { context.commands.isEmpty && model == nil }
        window.close()
    }

    private func wait(_ holds: @MainActor () -> Bool) async throws {
        for _ in 0..<200 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }

    private final class Model: ObservableObject {}

    private struct CommandPage: View {

        @StateObject var model: Model
        @Environment(\.macPageContext)
        private var context

        init(model: Model) { _model = StateObject(wrappedValue: model) }

        var body: some View {
            Color.clear.macCommands([MacCommand("today", title: "Today") { _ = (model, context) }])
        }
    }

    func testOneConversationTakesTheObjectsThatWaitAndAnObjectWaitsOnce() {
        let objects = MacSempObjects()
        let task = SempTarget(kind: .task, title: "Call", itemId: "t")
        objects.add([task])
        objects.add([task, SempTarget(kind: .mail, title: "Re: Offer")])
        XCTAssertEqual(objects.take().map(\.title), ["Call", "Re: Offer"])
        XCTAssertEqual(objects.take(), [])
    }
}
