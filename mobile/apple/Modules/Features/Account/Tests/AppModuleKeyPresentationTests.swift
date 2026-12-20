import CoreKit
import XCTest

@testable import AccountFeature

final class AppModuleKeyPresentationTests: XCTestCase {

    // MARK: - Tests
    func testEveryAppModuleHasItsOwnNameDescriptionSymbolAndIdentifier() {
        let keys = AppModuleKey.allCases
        for texts in [keys.map(\.name), keys.map(\.summary), keys.map(\.symbol), keys.map(\.identifier)] {
            XCTAssertEqual(Set(texts).count, keys.count)
            XCTAssertTrue(texts.allSatisfy { !$0.isEmpty })
        }
        for key in keys {
            XCTAssertFalse(key.name.hasPrefix("modules."), "\(key) has no name in the catalog")
            XCTAssertFalse(key.summary.hasPrefix("modules."), "\(key) has no description in the catalog")
        }
    }

    func testEachSwitchHasTheIdentifierOfItsAppModule() {
        XCTAssertEqual(
            AppModuleKey.allCases.map { AccountIdentifiers.modulesSwitchPrefix + $0.identifier },
            [
                "modules.switch.books", "modules.switch.movies", "modules.switch.recipes",
                "modules.switch.transcripts", "modules.switch.finance", "modules.switch.habits",
                "modules.switch.appBlocking"
            ]
        )
    }

    func testTheNamesAreThoseOfTheAppModules() {
        XCTAssertEqual(AppModuleKey.allCases.map(\.name), [
            "Books", "Movies/TV", "Recipes", "Transcripts", "Finance", "Habits", "App blocking"
        ])
    }

    func testEveryTextOfTheScreenIsInTheCatalogInCzechToo() throws {
        let czech = try czechBundle()
        let keys = [
            "profile.row.modules", "modules.title", "modules.books.name", "modules.books.description",
            "modules.movies.name", "modules.movies.description", "modules.recipes.name",
            "modules.recipes.description", "modules.transcripts.name", "modules.transcripts.description",
            "modules.finance.name", "modules.finance.description", "modules.habits.name", "modules.habits.description",
            "modules.appBlocking.name", "modules.appBlocking.description",
            "modules.off.title", "modules.off.message", "modules.off.confirm", "modules.off.cancel"
        ] + Self.appBlockingKeys
        for key in keys {
            let text = czech.localizedString(forKey: key, value: nil, table: nil)
            XCTAssertNotEqual(text, key, "\(key) has no Czech text")
            XCTAssertFalse(text.isEmpty)
        }
        XCTAssertEqual(czech.localizedString(forKey: "modules.books.name", value: nil, table: nil), "Knihy")
        XCTAssertEqual(czech.localizedString(forKey: "modules.transcripts.name", value: nil, table: nil), "Přepisy")
        XCTAssertTrue(czech.localizedString(forKey: "modules.off.title", value: nil, table: nil).contains("%@"))
    }

    // MARK: - Helpers
    private static let appBlockingKeys = [
        "appBlocking.title", "appBlocking.landing.title", "appBlocking.landing.overview",
        "appBlocking.landing.calendar", "appBlocking.landing.journal", "appBlocking.wait.title",
        "appBlocking.choices.footer", "appBlocking.saveFailed", "appBlocking.setup.header", "appBlocking.setup.step1",
        "appBlocking.setup.step2", "appBlocking.setup.step3", "appBlocking.stats.header", "appBlocking.stats.pauses",
        "appBlocking.stats.resisted", "appBlocking.stats.time", "appBlocking.stats.unavailable",
        "appBlocking.stats.footer", "appBlocking.return.title", "appBlocking.return.off", "appBlocking.return.footer",
        "appBlocking.allowSkip.title", "appBlocking.allowSkip.footer", "appBlocking.shortcut.add",
        "appBlocking.shortcut.addManual", "appBlocking.shortcut.recognised", "appBlocking.shortcut.footer"
    ]

    private func czechBundle() throws -> Bundle {
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        return try XCTUnwrap(Bundle(path: path))
    }
}
