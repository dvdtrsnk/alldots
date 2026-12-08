import CoreKit
import XCTest

@testable import SleepFeature

final class SleepStepTests: XCTestCase {

    func testThePagesPushedOverTheRootLeadToTheShownPage() {
        let cases: [(page: SleepPage, root: SleepPage, pushed: [SleepPage])] = [
            (.main, .main, []),
            (.night, .night, []),
            (.remind, .remind, []),
            (.main, .night, [.main]),
            (.night, .main, [.main]),
            (.remind, .main, [.remind]),
            (.sound, .main, [.sound]),
            (.goal, .main, [.goal]),
            (.remind, .night, [.main, .remind]),
            (.sound, .night, [.main, .sound]),
            (.goal, .night, [.main, .goal])
        ]
        for testCase in cases {
            XCTAssertEqual(
                SleepStep.pages(to: testCase.page, from: testCase.root),
                testCase.pushed,
                "\(testCase.page) over \(testCase.root)"
            )
        }
    }

    func testPoppingPagesSendsOneBackPerPageThatLeftTheStack() {
        let cases: [(pushed: Int, remaining: Int, backs: Int)] = [
            (2, 1, 1),
            (2, 0, 2),
            (1, 0, 1),
            (1, 1, 0),
            (0, 0, 0),
            (1, 2, 0)
        ]
        for testCase in cases {
            XCTAssertEqual(
                SleepStep.backs(pushed: testCase.pushed, remaining: testCase.remaining),
                testCase.backs,
                "\(testCase.pushed) pushed, \(testCase.remaining) remaining"
            )
        }
    }
}
