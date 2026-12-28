import Foundation
import XCTest

@testable import Alldots

/// The catalog lookup over a small fixture and over the catalog bundled with the app.
final class AppBlockingCatalogTests: XCTestCase {

    private static let fixture = Data("""
    {"version":1,"apps":[
      {"id":"com.apple.mobileslideshow","names":["Photos","Fotky"],"scheme":"photos-redirect://","link":null},
      {"id":"com.burbn.instagram","names":["Instagram"],"scheme":"instagram://","link":"https://www.instagram.com/"},
      {"id":"com.example.wallet","names":["Peněženka"],"scheme":null,"link":null}
    ]}
    """.utf8)

    private func fixtureCatalog() throws -> AppBlockingCatalog {
        try AppBlockingCatalog(data: Self.fixture)
    }

    // MARK: - Fixture
    func testAnExactNameFindsItsApp() throws {
        let entry = try XCTUnwrap(fixtureCatalog().entry(forName: "Instagram"))
        XCTAssertEqual(entry.id, "com.burbn.instagram")
    }

    func testCaseAccentsSpacingAndPunctuationDoNotMatter() throws {
        let catalog = try fixtureCatalog()
        let names = ["  FOTKY ", "fotky", "F o t k y", "Fotky!", "PENĚŽENKA", "Penezenka", "Pene\u{0301}z\u{030C}enka"]
        for name in names {
            XCTAssertNotNil(catalog.entry(forName: name), name)
        }
        XCTAssertEqual(catalog.entry(forName: "  FOTKY ")?.id, "com.apple.mobileslideshow")
    }

    func testTheAppKeyIsTheBundleIdOfACatalogAppOtherwiseTheNormalisedName() throws {
        let catalog = try fixtureCatalog()
        XCTAssertEqual(catalog.appKey(forName: " INSTAGRAM "), "com.burbn.instagram")
        XCTAssertEqual(catalog.appKey(forName: "Peněženka"), "com.example.wallet")
        XCTAssertEqual(catalog.appKey(forName: "Stocks Pro!"), "stockspro")
        XCTAssertEqual(catalog.appKey(forName: "Stocks Pro"), catalog.appKey(forName: "stocks-pro"))
    }

    func testAnUnknownNameAMereSubstringAndAnEmptyNameFindNothing() throws {
        let catalog = try fixtureCatalog()
        for name in ["Instagr", "Instagram Lite", "Facebook", "", "   ", "!!!"] {
            XCTAssertNil(catalog.entry(forName: name), name)
        }
    }

    func testTheOpenLinksAreTheSchemeThenTheUniversalLinkAndNoneWhenThereIsNeither() throws {
        let catalog = try fixtureCatalog()
        XCTAssertEqual(
            catalog.entry(forName: "Instagram")?.openLinks.map(\.absoluteString),
            ["instagram://", "https://www.instagram.com/"]
        )
        XCTAssertEqual(catalog.entry(forName: "Photos")?.openLinks.map(\.absoluteString), ["photos-redirect://"])
        XCTAssertEqual(catalog.entry(forName: "Peněženka")?.openLinks, [])
    }

    func testAFileOfAnotherVersionIsRefused() {
        let data = Data(#"{"version":2,"apps":[]}"#.utf8)
        XCTAssertThrowsError(try AppBlockingCatalog(data: data))
    }

    func testTheKeyKeepsLettersAndNumbersOfEveryScript() {
        XCTAssertEqual(AppBlockingCatalog.normalize("メール"), "メール")
        XCTAssertEqual(AppBlockingCatalog.normalize("Pošta 2.0"), "posta20")
        XCTAssertEqual(AppBlockingCatalog.normalize("Пошта"), "пошта")
    }

    // MARK: - Bundled catalog
    func testTheBundledCatalogFindsTheAppsTheBriefNames() throws {
        let catalog = AppBlockingCatalog.bundled
        let expectations: [(name: String, id: String)] = [
            ("Instagram", "com.burbn.instagram"),
            ("Mail", "com.apple.mobilemail"),
            ("Pošta", "com.apple.mobilemail"),
            ("メール", "com.apple.mobilemail"),
            ("Fotky", "com.apple.mobileslideshow"),
            ("Fotos", "com.apple.mobileslideshow"),
            ("Photos", "com.apple.mobileslideshow"),
            ("Maps", "com.apple.Maps"),
            ("  FOTKY ", "com.apple.mobileslideshow"),
            ("Akcie", "com.apple.stocks")
        ]
        for expectation in expectations {
            XCTAssertEqual(catalog.entry(forName: expectation.name)?.id, expectation.id, expectation.name)
        }
        XCTAssertNotNil(catalog.entry(forName: "TikTok"))
    }

    func testTheBundledCatalogKnowsNothingOfAMadeUpNameOrAnEmptyOne() {
        XCTAssertNil(AppBlockingCatalog.bundled.entry(forName: "No Such App Anywhere"))
        XCTAssertNil(AppBlockingCatalog.bundled.entry(forName: ""))
    }

    /// The schemes of the bundled file that are not `scheme://...` URLs a person can open: a scheme must start with a
    /// letter, and Settings has no authority part.
    private static let knownMalformedSchemes: Set<String> = ["App-prefs:"]

    func testEverySchemeOfTheBundledCatalogIsASchemeUrlAndEveryLinkIsHttps() throws {
        let catalog = AppBlockingCatalog.bundled
        XCTAssertGreaterThan(catalog.entries.count, 500)
        var malformed: Set<String> = []
        for entry in catalog.entries {
            if let scheme = entry.scheme {
                let pattern = #"^[A-Za-z][A-Za-z0-9+.-]*://\S*$"#
                let wellFormed = scheme.range(of: pattern, options: .regularExpression) != nil
                if wellFormed {
                    let url = try XCTUnwrap(URL(string: scheme), "\(entry.id): \(scheme)")
                    XCTAssertFalse(["http", "https"].contains(url.scheme?.lowercased()), "\(entry.id): \(scheme)")
                } else {
                    malformed.insert(scheme)
                }
            }
            if let link = entry.link {
                let url = try XCTUnwrap(URL(string: link), "\(entry.id): \(link)")
                XCTAssertEqual(url.scheme, "https", "\(entry.id): \(link)")
                XCTAssertNotNil(url.host, "\(entry.id): \(link)")
            }
        }
        XCTAssertTrue(malformed.isSubset(of: Self.knownMalformedSchemes), "\(malformed.sorted())")
    }

    func testTheBundledFileIsVersionOne() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "AppBlockingCatalog", withExtension: "json"))
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
        let root = try XCTUnwrap(object as? [String: Any])
        XCTAssertEqual(root["version"] as? Int, 1)
    }
}
