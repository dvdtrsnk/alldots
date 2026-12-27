import CoreKit
import SwiftUI
import XCTest

@testable import JournalFeature

final class JournalFormattingTests: XCTestCase {

    // MARK: - Colors
    func testHexColorsAreReadAndBadOnesRefused() {
        XCTAssertNotNil(Color(hex: "#007AFF"))
        XCTAssertNotNil(Color(hex: "AF52DE"))
        XCTAssertNil(Color(hex: "#FFF"))
        XCTAssertNil(Color(hex: "not a color"))
        XCTAssertNil(Color(hex: ""))
    }

    // MARK: - Failures
    func testAChangeOfACapturedItemSaysWhatItsCardDoes() {
        let messages = [nil, InboxItemRefusal.cardInSpace, .cardEnteringSpace].map {
            InboxItemChangeFailure(kind: .rejected, refusal: $0).message
        }
        XCTAssertEqual(messages.first, FailureKind.message(for: .rejected))
        XCTAssertEqual(Set(messages).count, 3)
        XCTAssertFalse(messages.contains { $0.hasPrefix("journal.") }, "Every text is in the catalog")
    }

    // MARK: - Dates
    // MARK: - Page turns
    func testTheFingerTurnsThePagePastAThirdOfTheWidthOrWithAFlickTheWayItMoved() {
        XCTAssertEqual(JournalPagerRules.turn(offset: -150, width: 400, speed: 0), 1)
        XCTAssertEqual(JournalPagerRules.turn(offset: 150, width: 400, speed: 0), -1)
        XCTAssertNil(JournalPagerRules.turn(offset: -130, width: 400, speed: 0))
        XCTAssertEqual(JournalPagerRules.turn(offset: -40, width: 400, speed: -800), 1)
        XCTAssertEqual(JournalPagerRules.turn(offset: 40, width: 400, speed: 800), -1)
        // A flick against the way the page moved springs back.
        XCTAssertNil(JournalPagerRules.turn(offset: -40, width: 400, speed: 800))
        XCTAssertNil(JournalPagerRules.turn(offset: -40, width: 400, speed: -400), "Too slow for a flick")
        XCTAssertNil(JournalPagerRules.turn(offset: 0, width: 400, speed: -900))
        XCTAssertNil(JournalPagerRules.turn(offset: -300, width: 0, speed: 0), "No width, no turn")
    }

    func testTheSlotThatLeftTheViewGoesRoundToTheOtherSide() {
        XCTAssertEqual(JournalPagerRules.places([-1, 0, 1], afterTurning: 1), [1, -1, 0])
        XCTAssertEqual(JournalPagerRules.places([1, -1, 0], afterTurning: -1), [-1, 0, 1])
        XCTAssertEqual(JournalPagerRules.places([-1, 0, 1], afterTurning: -1), [0, 1, -1])
        XCTAssertEqual(JournalPagerRules.places([-1, 0, 1], afterTurning: 0), [-1, 0, 1])
    }

    @MainActor
    func testTheDeviceDayIsWrittenAsAnIsoDay() throws {
        var parts = DateComponents()
        parts.year = 2026
        parts.month = 3
        parts.day = 5
        parts.hour = 23
        let date = try XCTUnwrap(IsoDay.calendar.date(from: parts))
        XCTAssertEqual(JournalDates.deviceToday(now: date), "2026-03-05")
    }

    @MainActor
    func testDaysAreParsedAndImpossibleOnesRefused() {
        XCTAssertNotNil(JournalDates.date("2026-10-16"))
        XCTAssertNil(JournalDates.date("2026-10"))
        XCTAssertNil(JournalDates.date("soon"))
        XCTAssertEqual(JournalDates.year("2026-10-16"), 2026)
        XCTAssertEqual(JournalDates.year("soon"), 0)
    }

    @MainActor
    func testTitlesNameTheDayMonthAndQuarter() {
        XCTAssertEqual(JournalDates.dayTitle("2026-10-16"), "Friday, October 16, 2026")
        XCTAssertEqual(JournalDates.monthTitle("2026-10-01"), "October 2026")
        XCTAssertEqual(JournalDates.quarterSpan(start: "2026-10-01"), "October – December")
        XCTAssertEqual(JournalDates.dayTitle("soon"), "soon")
    }

    @MainActor
    func testAxisLabelsFollowTheIsoWeekdayAndMonth() {
        XCTAssertEqual(JournalDates.weekdayShort(1), "Mon")
        XCTAssertEqual(JournalDates.weekdayShort(7), "Sun")
        XCTAssertEqual(JournalDates.monthShort(1), "Jan")
        XCTAssertEqual(JournalDates.monthShort(12), "Dec")
    }

    @MainActor
    func testTheAxisCellsAreNamedForTheEyeAndForVoiceOver() {
        let day = JournalAxisCell(
            kind: .day, start: "2026-10-16", year: 2026, quarter: 4, month: 10, day: 16, weekday: 5,
            onPath: true, current: false, today: false
        )
        let quarter = JournalAxisCell(
            kind: .quarter, start: "2026-10-01", year: 2026, quarter: 4, month: 10, day: 1, weekday: 4,
            onPath: true, current: false, today: false
        )
        XCTAssertEqual(day.accessibilityTitle, "Friday, October 16, 2026")
        XCTAssertEqual(quarter.title, "Q4")
        XCTAssertEqual(quarter.accessibilityTitle, "Q4 2026")
    }

    @MainActor
    func testClockAndWeekRange() {
        let nineFive = JournalDates.clock(minutes: 545)
        XCTAssertTrue(nineFive.contains("9"), nineFive)
        XCTAssertTrue(nineFive.contains("05"), nineFive)
        XCTAssertEqual(JournalDates.clock(minutes: 1440), JournalDates.clock(minutes: 0))
        XCTAssertNotEqual(JournalDates.clock(minutes: 0), JournalDates.clock(minutes: 720))
        XCTAssertFalse(JournalDates.weekRange(first: "2026-10-12", last: "2026-10-18").isEmpty)
        XCTAssertEqual(JournalDates.weekRange(first: "x", last: "y"), "x – y")
    }

    // MARK: - Copy
    func testFailureMessagesAreTranslatedToCzech() throws {
        let czech = try czechBundle()
        let message = { (key: String) in czech.localizedString(forKey: key, value: nil, table: nil) }
        XCTAssertEqual(message("failure.unavailable"), "Obsah teď není dostupný.")
        XCTAssertEqual(message("failure.unexpected"), "Něco se pokazilo.")
        XCTAssertEqual(FailureKind.message(for: .notFound), "This could not be found.")
        XCTAssertEqual(FailureKind.message(for: nil), "Something went wrong.")
    }

    func testTheBoardsCzechTextsAreInTheCatalog() throws {
        let czech = try czechBundle()
        let message = { (key: String) in czech.localizedString(forKey: key, value: nil, table: nil) }
        XCTAssertEqual(message("journal.title"), "Deník")
        XCTAssertEqual(message("journal.today"), "Dnes")
        XCTAssertEqual(message("journal.events.none"), "Žádné události")
        XCTAssertEqual(message("journal.week"), "Týden %lld")
        XCTAssertEqual(message("journal.quarter"), "%lld. kvartál")
    }

    func testTheNoticeOfUnreadEventsNamesEveryProjectAndIsNoneWithoutOne() throws {
        let czech = try czechBundle()
        let english = Locale(identifier: "en_US")
        let cases: [(names: [String], bundle: Bundle, locale: Locale, text: String?)] = [
            ([], .module, english, nil),
            (["Home"], .module, english, "Could not load the events of: Home. The rest is shown."),
            (["Home", "Camp"], .module, english, "Could not load the events of: Home and Camp. The rest is shown."),
            ([], czech, Locale(identifier: "cs_CZ"), nil),
            (["Home"], czech, Locale(identifier: "cs_CZ"),
             "Nepodařilo se načíst události projektů: Home. Zbytek vidíš."),
            (["Home", "Camp"], czech, Locale(identifier: "cs_CZ"),
             "Nepodařilo se načíst události projektů: Home a Camp. Zbytek vidíš.")
        ]
        for (names, bundle, locale, text) in cases {
            XCTAssertEqual(JournalUnavailableEvents.text(names, bundle: bundle, locale: locale), text)
        }
    }

    // MARK: - Helpers
    private func czechBundle() throws -> Bundle {
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        return try XCTUnwrap(Bundle(path: path))
    }
}
