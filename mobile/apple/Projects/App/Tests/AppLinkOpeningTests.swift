import Foundation
import XCTest

@testable import Alldots

/// The order in which the links of an app are tried.
@MainActor
final class AppLinkOpeningTests: XCTestCase {

    private let scheme = URL(string: "instagram://")
    private let link = URL(string: "https://www.instagram.com/")

    private func open(_ links: [URL], accepting accepted: Set<URL>) -> [URL] {
        var tried: [URL] = []
        AppLinkOpening.open(links) { url, answer in
            tried.append(url)
            answer(accepted.contains(url))
        }
        return tried
    }

    func testTheSchemeIsTriedFirstAndTheLinkIsLeftAloneWhenItOpens() throws {
        let links = try [XCTUnwrap(scheme), XCTUnwrap(link)]
        XCTAssertEqual(open(links, accepting: [links[0]]), [links[0]])
    }

    func testTheUniversalLinkIsTriedWhenTheSchemeIsRefused() throws {
        let links = try [XCTUnwrap(scheme), XCTUnwrap(link)]
        XCTAssertEqual(open(links, accepting: [links[1]]), links)
    }

    func testWhenEveryLinkIsRefusedBothAreTriedOnceAndNothingIsOpened() throws {
        let links = try [XCTUnwrap(scheme), XCTUnwrap(link)]
        XCTAssertEqual(open(links, accepting: []), links)
    }

    func testNoLinkMeansNoAttempt() {
        XCTAssertEqual(open([], accepting: []), [])
    }
}
