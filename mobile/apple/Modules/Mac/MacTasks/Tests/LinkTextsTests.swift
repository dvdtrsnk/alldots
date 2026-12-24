import CoreKit
@testable import MacTasks
import XCTest

final class LinkTextsTests: XCTestCase {

    // MARK: - Properties
    private let states: [LinkState] = [.inherited, .broken]

    // MARK: - Texts
    func testTheMenuNamesWhereAValueComesFrom() {
        for subject in [LinkSubject.project, .people] {
            for state in states {
                for bySemp in [false, true] {
                    let link = ValueLink(state: state, sourceTitle: "Alldots", brokenBySemp: bySemp)
                    let text = LinkTexts.text(subject, link)
                    XCTAssertTrue(text.contains("Alldots"), text)
                    let unknown = LinkTexts.text(subject, ValueLink(state: state, brokenBySemp: bySemp))
                    XCTAssertFalse(unknown.contains("%"), unknown)
                }
            }
        }
    }

    func testALinkEndedBySempIsToldApartFromOneThePersonEnded() {
        for subject in [LinkSubject.project, .people] {
            let texts = [false, true].map {
                LinkTexts.text(subject, ValueLink(state: .broken, sourceTitle: "Alldots", brokenBySemp: $0))
            }
            XCTAssertNotEqual(texts[0], texts[1])
        }
    }

    func testEveryStateOfEachValueHasItsOwnTitleAndTheCompanyIsOnlyComputed() {
        let titles = [LinkSubject.project, .people].flatMap { subject in
            states.map { LinkTexts.title(subject, ValueLink(state: $0)) }
        } + [LinkTexts.title(.company, ValueLink(state: .derived))]
        XCTAssertEqual(Set(titles).count, titles.count)
        XCTAssertNil(LinkSubject.company.linkedValue)
    }
}
