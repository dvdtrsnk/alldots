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
        let words = failures.map(MacSyncStatusRow.reason)
        XCTAssertEqual(Set(words).count, failures.count)
        XCTAssertFalse(words.contains { $0.hasPrefix("sync.") })
    }

    private func change(_ kind: RefusedChangeKind, title: String?) -> RefusedChange {
        RefusedChange(id: "1", title: title, kind: kind, reason: .rejected)
    }
}
