import Foundation
@testable import MacShell
import XCTest

final class MacGreetingTests: XCTestCase {

    // MARK: - Properties
    private let calendar = Calendar(identifier: .gregorian)

    // MARK: - Tests
    func testTheGreetingChangesAtFiveNineTwelveAndEighteen() throws {
        let bands = [[5, 8], [9, 11], [12, 17], [18, 23, 0, 4]]
        let greetings = try bands.map { hours in Set(try hours.map { try text(at: $0, name: nil) }) }
        XCTAssertEqual(greetings.map(\.count), [1, 1, 1, 1])
        // English has one greeting for the whole morning.
        let isEnglish = Bundle(for: MacWindowModel.self).preferredLocalizations.first == "en"
        XCTAssertEqual(greetings[0] == greetings[1], isEnglish)
        XCTAssertEqual(Set(greetings).count, isEnglish ? 3 : 4)
    }

    func testOnlyAnEnglishGreetingCallsThePersonByTheGivenName() throws {
        for hour in [4, 5, 9, 12, 18] {
            let plain = try text(at: hour, name: nil)
            XCTAssertEqual(try text(at: hour, name: "Ada Lovelace"), "\(plain), Ada")
            XCTAssertEqual(try text(at: hour, name: "Ada Lovelace", isEnglish: false), plain)
        }
    }

    // MARK: - Helpers
    private func text(at hour: Int, name: String?, isEnglish: Bool = true) throws -> String {
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: hour)))
        return MacGreeting.text(at: date, name: name, calendar: calendar, isEnglish: isEnglish)
    }
}
