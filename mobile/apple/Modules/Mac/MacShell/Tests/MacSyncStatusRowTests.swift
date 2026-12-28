import CoreKit
@testable import MacShell
import XCTest

@MainActor
final class MacSyncStatusRowTests: XCTestCase {

    func testEveryRefusedChangeSaysWhatItDidAndToWhat() {
        let kinds: [RefusedChangeKind] = [.created, .changed, .deleted, .other]
        let words = kinds.map { MacSyncStatusRow.title(of: change($0, title: nil)) }
        XCTAssertEqual(Set(words).count, kinds.count)
        XCTAssertFalse(words.contains { $0.hasPrefix("sync.") })
        for (kind, word) in zip(kinds, words) {
            let titled = MacSyncStatusRow.title(of: change(kind, title: "Alldots"))
            XCTAssertTrue(titled.contains(word) && titled.contains("Alldots"), titled)
            XCTAssertEqual(MacSyncStatusRow.title(of: change(kind, title: "")), word)
        }
    }

    func testEveryReasonHasItsOwnWords() {
        let failures: [FailureKind] = [.unavailable, .invalidData, .unauthorized, .notFound, .rejected]
        let changes = failures.map { RefusedChange(id: "1", title: nil, kind: .changed, reason: $0) }
            + [InboxItemRefusal.cardInSpace, .cardEnteringSpace].map {
                RefusedChange(id: "1", title: nil, kind: .changed, reason: .rejected, inboxItem: $0)
            }
        let words = changes.map { MacSyncStatusRow.reason(of: $0) }
        XCTAssertEqual(Set(words).count, changes.count)
        XCTAssertFalse(words.contains { $0.hasPrefix("sync.") })
    }

    func testAValueOfARefusedChangeSaysBothItsTextsOrNone() throws {
        let words = try XCTUnwrap(
            MacSyncStatusRow.words(of: RefusedValue(property: "Place", mine: "", theirs: "Office"))
        )
        XCTAssertTrue(words.theirs.contains("Office"), words.theirs)
        XCTAssertFalse([words.mine, words.theirs].contains { $0.contains("sync.") }, "The texts are in the catalog")
        XCTAssertNil(MacSyncStatusRow.words(of: RefusedValue(property: "Repeat", mine: nil, theirs: nil)))
    }

    func testAListedTextReachesTheListWholeInBothLanguages() throws {
        let text = String(repeating: "A long sentence of a note.\n", count: 40)
        for (language, prefix) in [("en", "Your change: "), ("cs", "Tvoje změna: ")] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            XCTAssertEqual(MacSyncStatusRow.written(text, bundle: bundle), prefix + text)
        }
    }

    private func change(_ kind: RefusedChangeKind, title: String?) -> RefusedChange {
        RefusedChange(id: "1", title: title, kind: kind, reason: .rejected)
    }
}
