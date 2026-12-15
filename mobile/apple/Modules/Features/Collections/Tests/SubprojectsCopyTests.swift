import CoreKit
import Foundation
import XCTest

@testable import CollectionsFeature

/// The words of a project's subprojects: the offer to close them, the section, and what deleting the project does to
/// them, in both languages and with the plural forms Czech needs.
final class SubprojectsCopyTests: XCTestCase {

    // MARK: - Properties
    private let keys = [
        "project.parent.label", "project.subprojects", "project.subproject.closed", "project.onlyThis",
        "project.onlyThis.footer", "project.closeOffer.title", "project.closeOffer.confirm",
        "project.closeOffer.dismiss"
    ]

    private func bundle(_ language: String) throws -> Bundle {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        return try XCTUnwrap(Bundle(path: path), language)
    }

    private func text(_ key: String, language: String) throws -> String {
        try bundle(language).localizedString(forKey: key, value: "<missing>", table: nil)
    }

    /// `key` with `count` written the way the app writes it, in `language`.
    private func counted(_ key: String.LocalizationValue, _ language: String) throws -> String {
        String(localized: key, bundle: try bundle(language), locale: Locale(identifier: language))
    }

    // MARK: - Catalog
    func testEveryKeyIsTranslatedToEnglishAndCzech() throws {
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertFalse(english.isEmpty || czech.isEmpty, key)
            XCTAssertNotEqual(english, czech, key)
        }
    }

    // MARK: - Deletion
    func testTheSubprojectsOfADeletedProjectAreCountedInEnglish() throws {
        XCTAssertEqual(try counted("delete.subprojects \(1)", "en"), "1 subproject becomes a standalone project")
        XCTAssertEqual(try counted("delete.subprojects \(2)", "en"), "2 subprojects become standalone projects")
        XCTAssertEqual(try counted("delete.subprojects \(11)", "en"), "11 subprojects become standalone projects")
    }

    func testTheSubprojectsOfADeletedProjectAreCountedWithEachCzechPluralForm() throws {
        XCTAssertEqual(try counted("delete.subprojects \(1)", "cs"), "1 podprojekt se stane samostatným projektem")
        XCTAssertEqual(try counted("delete.subprojects \(2)", "cs"), "2 podprojekty se stanou samostatnými projekty")
        XCTAssertEqual(try counted("delete.subprojects \(4)", "cs"), "4 podprojekty se stanou samostatnými projekty")
        XCTAssertEqual(try counted("delete.subprojects \(5)", "cs"), "5 podprojektů se stane samostatnými projekty")
        XCTAssertEqual(try counted("delete.subprojects \(0)", "cs"), "0 podprojektů se stane samostatnými projekty")
    }

    // MARK: - Close offer
    func testTheCloseOfferCountsTheActiveSubprojectsInEnglish() {
        XCTAssertEqual(
            CloseOfferAlert.message(for: CloseOffer(status: .done, count: 1)),
            "1 subproject below this project is still active."
        )
        XCTAssertEqual(
            CloseOfferAlert.message(for: CloseOffer(status: .archived, count: 3)),
            "3 subprojects below this project are still active."
        )
    }

    func testTheCloseOfferCountsTheActiveSubprojectsWithEachCzechPluralForm() throws {
        XCTAssertEqual(
            try counted("project.closeOffer.message \(1)", "cs"),
            "Pod tímto projektem je stále aktivní 1 podprojekt."
        )
        XCTAssertEqual(
            try counted("project.closeOffer.message \(3)", "cs"),
            "Pod tímto projektem jsou stále aktivní 3 podprojekty."
        )
        XCTAssertEqual(
            try counted("project.closeOffer.message \(7)", "cs"),
            "Pod tímto projektem je stále aktivních 7 podprojektů."
        )
    }

    func testTheOfferToCloseTheSubprojectsNamesBothChoices() throws {
        XCTAssertEqual(try text("project.closeOffer.confirm", language: "en"), "Close subprojects too")
        XCTAssertEqual(try text("project.closeOffer.dismiss", language: "en"), "Just this project")
        XCTAssertEqual(try text("project.onlyThis", language: "en"), "Only this project")
    }
}
