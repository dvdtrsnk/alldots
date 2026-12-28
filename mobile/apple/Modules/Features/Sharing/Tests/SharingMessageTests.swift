import CoreKit
import XCTest

@testable import SharingFeature

final class SharingMessageTests: XCTestCase {

    // MARK: - Properties
    private let languages = ["en", "cs"]
    private let person = ProjectPersonRow(userId: "u1", name: "Jana", role: .editor)

    private func assertTexts(_ texts: [String], _ context: String) {
        for text in texts {
            XCTAssertFalse(text.isEmpty, context)
            XCTAssertFalse(text.hasPrefix("sharing.") || text.hasPrefix("failure."), "\(context): \(text)")
        }
    }

    // MARK: - Tests
    func testEveryRefusalBlockKindRoleAndConfirmationHasATextInBothLanguages() throws {
        let kinds: [FailureKind?] = [.unavailable, .invalidData, .unauthorized, .notFound, .rejected, nil]
        let confirmations: [SharingConfirmation] = [
            .end, .trash, .leave, .remove(person), .handOver(person), .replaceFeedLink, .revokeFeedLink
        ]
        for language in languages {
            let bundle = try bundle(language)
            assertTexts(ProjectSharingRefusal.allCases.map { $0.message(bundle: bundle) }, language)
            assertTexts(ProjectSharingBlock.allCases.map { $0.message(bundle: bundle) }, language)
            assertTexts(kinds.map { FailureKind.message(for: $0, bundle: bundle) }, language)
            assertTexts([SpaceRole.owner, .editor, .viewer].map { $0.title(bundle: bundle) }, language)
            for confirmation in confirmations {
                assertTexts(
                    [
                        confirmation.title(bundle: bundle),
                        confirmation.message(bundle: bundle),
                        confirmation.action(bundle: bundle)
                    ],
                    "\(language) \(confirmation)"
                )
            }
        }
    }

    func testTheReasonOfTheServerComesBeforeTheKind() throws {
        let english = try bundle("en")
        let failure = ProjectSharingFailure(kind: .unavailable, refusal: .alreadyShared)
        XCTAssertEqual(failure.message(bundle: english), ProjectSharingRefusal.alreadyShared.message(bundle: english))
    }

    func testNoTextOfTheCatalogNamesASpace() throws {
        for language in languages {
            let texts = try catalogValues(try bundle(language))
            XCTAssertGreaterThan(texts.count, 100, language)
            for text in texts {
                XCTAssertFalse(text.localizedCaseInsensitiveContains("space"), text)
                XCTAssertFalse(text.localizedCaseInsensitiveContains("prostor"), text)
            }
        }
    }
}

// MARK: - Private
private extension SharingMessageTests {

    /// Every value of the compiled catalog, the plural forms included.
    func catalogValues(_ bundle: Bundle) throws -> [String] {
        var values: [String] = []
        for type in ["strings", "stringsdict"] {
            if let url = bundle.url(forResource: "Localizable", withExtension: type) {
                let dictionary = try XCTUnwrap(NSDictionary(contentsOf: url))
                collect(dictionary, into: &values)
            }
        }
        return values
    }

    func collect(_ value: Any, into values: inout [String]) {
        if let text = value as? String {
            values.append(text)
        } else if let dictionary = value as? [String: Any] {
            dictionary.values.forEach { collect($0, into: &values) }
        }
    }
}
