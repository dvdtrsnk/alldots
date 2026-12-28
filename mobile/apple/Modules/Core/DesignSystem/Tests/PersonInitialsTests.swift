import XCTest

@testable import DesignSystem

@MainActor
final class PersonInitialsTests: XCTestCase {

    // MARK: - Initials
    func testInitialsOfANameOrAnAddress() {
        let cases: [(name: String, initials: String)] = [
            ("Jana Nováková", "JN"),
            ("jana.novak@example.cz", "JN"),
            ("Jana", "J"),
            ("jana marie nováková", "JM"),
            ("émile zola", "ÉZ"),
            ("", "?"),
            ("  ", "?"),
            ("@example.cz", "?"),
        ]

        for (name, initials) in cases {
            XCTAssertEqual(PersonInitials.initials(of: name), initials, "name: \(name)")
        }
    }

    // MARK: - Badges
    func testTheBadgesShowTwoPeopleAndCountTheOthers() {
        let names = ["Anna Adams", "Bob Brown", "Cyril Cole", "Dana Drew", "Eva Ek"]
        let cases: [(count: Int, badges: [String])] = [
            (1, ["AA"]),
            (2, ["AA", "BB"]),
            (3, ["AA", "BB", "+1"]),
            (5, ["AA", "BB", "+3"]),
            (0, []),
        ]

        for (count, badges) in cases {
            XCTAssertEqual(PersonInitials.badges(of: Array(names.prefix(count))), badges, "people: \(count)")
        }
    }
}
