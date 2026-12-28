import CoreKit
@testable import MacSettings
import XCTest

@MainActor
final class SettingsFormatTests: XCTestCase {

    private let czech = Locale(identifier: "cs_CZ")
    private let english = Locale(identifier: "en_US")

    // MARK: - Account
    func testAPriceHasTwoDecimalsAndTheSeparatorOfTheLocale() {
        XCTAssertEqual(AccountFormat.usd(24.1, locale: czech), "$24,10")
        XCTAssertEqual(AccountFormat.usd(24.126, locale: english), "$24.13")
    }

    func testAMomentTakesTheMicrosecondsOfTheServer() throws {
        let plain = try XCTUnwrap(AccountFormat.instant("2026-12-21T08:12:00Z"))
        XCTAssertEqual(AccountFormat.instant("2026-12-21T08:12:00.123456Z"), plain)
        XCTAssertNil(AccountFormat.instant("yesterday"))
        XCTAssertNil(AccountFormat.moment(nil))
    }

    func testAMomentWithinAMinuteOrAheadOfThisClockIsNow() throws {
        let now = try XCTUnwrap(AccountFormat.instant("2026-12-21T08:12:00Z"))
        let words = { AccountFormat.relative($0, now: now, locale: self.english) }
        XCTAssertEqual(words("2026-12-21T08:11:30Z"), "now")
        XCTAssertEqual(words("2026-12-21T08:12:05Z"), "now")
        XCTAssertNotEqual(words("2026-12-21T08:02:00Z"), "now")
    }

    func testTheInitialsComeFromTheNameAndWithoutOneFromTheAddress() {
        XCTAssertEqual(AccountFormat.initials(name: "Adam Dvořák", email: "x@y.cz"), "AD")
        XCTAssertEqual(AccountFormat.initials(name: nil, email: "adam.dvorak@y.cz"), "AD")
        XCTAssertEqual(AccountFormat.initials(name: nil, email: nil), "")
    }

    func testAServerIsNamedByItsHost() {
        XCTAssertEqual(AccountFormat.host(of: "https://api.alldots.app:8443/x"), "api.alldots.app")
        XCTAssertNil(AccountFormat.host(of: nil))
    }

    // MARK: - Usage
    func testAMonthHasItsYearOnlyWhenItIsNotThisOne() throws {
        let now = try XCTUnwrap(AccountFormat.instant("2026-12-21T08:12:00Z"))
        XCTAssertEqual(UsageFormat.name(of: .month("2026-10"), locale: english, now: now), "October")
        XCTAssertEqual(UsageFormat.name(of: .month("2025-10"), locale: english, now: now), "October 2025")
        XCTAssertEqual(UsageFormat.name(of: .month("2026-10"), locale: czech, now: now), "Říjen")
        XCTAssertEqual(UsageFormat.name(of: .month("soon"), locale: english, now: now), "soon")
    }

    func testABarIsLabelledByItsDayOrItsMonth() {
        XCTAssertEqual(UsageFormat.label(of: "2026-10-21", locale: english), "10/21")
        XCTAssertEqual(UsageFormat.label(of: "2026-10", locale: english), "Oct 26")
    }

    func testAModelTellsItsTokensOrItsAudio() {
        let model = { (tokens: Int64?, audio: Double?) in
            UsageModelItem(
                name: "m", costUsd: 1, callCount: 1, inputTokens: tokens, outputTokens: tokens, audioSeconds: audio
            )
        }
        XCTAssertEqual(UsageFormat.amount(of: model(1_950_000, nil), locale: english), "3.9 M tokens")
        XCTAssertEqual(UsageFormat.amount(of: model(6_500, nil), locale: english), "13 k tokens")
        XCTAssertEqual(UsageFormat.amount(of: model(nil, 600), locale: english), "10 min of audio")
        XCTAssertNil(UsageFormat.amount(of: model(nil, nil), locale: english))
    }

    // MARK: - Chart
    func testTheDailyCapShowsOverDaysThatComeNearIt() {
        let days = [UsagePointItem(key: "2026-10-01", costUsd: 1), UsagePointItem(key: "2026-10-02", costUsd: 3)]
        XCTAssertEqual(UsageChart.shownCap(5, points: days), 5)
        XCTAssertNil(UsageChart.shownCap(50, points: days))
        XCTAssertNil(UsageChart.shownCap(nil, points: days))
        XCTAssertNil(UsageChart.shownCap(5, points: [UsagePointItem(key: "2026-10", costUsd: 30)]))
        XCTAssertGreaterThan(UsageChart.top(points: days, cap: 5), 5)
        XCTAssertGreaterThan(UsageChart.top(points: [], cap: nil), 0)
    }

    func testTheAxisLabelsAtMostSoManyBars() {
        let keys = (1...31).map(String.init)
        XCTAssertEqual(UsageChart.labelled(keys, at: 8), ["1", "5", "9", "13", "17", "21", "25", "29"])
        XCTAssertEqual(UsageChart.labelled(["a", "b"], at: 8), ["a", "b"])
        XCTAssertEqual(UsageChart.labelled([], at: 8), [])
    }

    // MARK: - App blocking
    func testAStoredChoiceOutsideTheOnesOfferedStaysInTheMenu() {
        XCTAssertEqual(AppBlockingPage.options([10, 20, 30], stored: 25), [10, 20, 25, 30])
        XCTAssertEqual(AppBlockingPage.options([10, 20], stored: 20), [10, 20])
    }

    // MARK: - About
    func testTheVersionNamesTheBuild() {
        let info = ["CFBundleShortVersionString": "1.4.0", "CFBundleVersion": "52"]
        XCTAssertEqual(AboutPage.version(info), "Version 1.4.0 (52)")
        XCTAssertEqual(
            AboutPage.version(info.merging(["AlldotsVariant": "dev"]) { _, new in new }), "Version 1.4.0 (52) dev"
        )
        XCTAssertNil(AboutPage.version([:]))
    }
}
