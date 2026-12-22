import CoreKit
@testable import MacKit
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
        context.setCommands([command("Today")])
        context.setCommands([command("Today")])
        XCTAssertEqual(changes, 1)
        context.setCommands([command("Tomorrow")])
        XCTAssertEqual(changes, 2)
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
