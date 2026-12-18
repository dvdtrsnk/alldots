import XCTest

@testable import TasksFeature

/// When the open card is scrolled above the keyboard: only when its bottom edge is under it.
final class CardRevealTests: XCTestCase {

    private struct Scenario {
        let name: String
        let cardBottom: CGFloat
        let listHeight: CGFloat
        let keyboardLift: CGFloat
        let covered: Bool
    }

    private let scenarios = [
        Scenario(name: "well above the keyboard", cardBottom: 400, listHeight: 800, keyboardLift: 300, covered: false),
        Scenario(name: "ending at the keyboard", cardBottom: 500, listHeight: 800, keyboardLift: 300, covered: false),
        Scenario(name: "one point under stays", cardBottom: 501, listHeight: 800, keyboardLift: 300, covered: false),
        Scenario(name: "two points under", cardBottom: 502, listHeight: 800, keyboardLift: 300, covered: true),
        Scenario(name: "far under the keyboard", cardBottom: 780, listHeight: 800, keyboardLift: 300, covered: true),
        Scenario(name: "no keyboard", cardBottom: 780, listHeight: 800, keyboardLift: 0, covered: false),
        Scenario(name: "list not measured yet", cardBottom: 780, listHeight: 0, keyboardLift: 300, covered: false)
    ]

    func testACardIsRevealedOnlyWhenItsBottomIsUnderTheKeyboard() {
        for scenario in scenarios {
            let covered = CardReveal.isCovered(
                cardBottom: scenario.cardBottom,
                listHeight: scenario.listHeight,
                keyboardLift: scenario.keyboardLift
            )
            XCTAssertEqual(covered, scenario.covered, scenario.name)
        }
    }
}
