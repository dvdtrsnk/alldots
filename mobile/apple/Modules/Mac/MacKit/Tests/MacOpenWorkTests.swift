@testable import MacKit
import XCTest

@MainActor
final class MacOpenWorkTests: XCTestCase {

    func testEveryAreaSavesUntilThePersonStaysAndLearnsThatTheSessionEnded() async {
        let work = MacOpenWork()
        let idle = Keeper(hasWork: false, finishes: false)
        let first = Keeper(hasWork: true, finishes: true)
        let second = Keeper(hasWork: true, finishes: false)
        let third = Keeper(hasWork: true, finishes: true)
        XCTAssertFalse(work.hasWork)
        for keeper in [idle, first, first, second, third] { work.register(keeper) }
        XCTAssertTrue(work.hasWork)
        let ends = await work.finish()
        XCTAssertFalse(ends)
        XCTAssertEqual([idle, first, second, third].map(\.calls), [[], ["finish"], ["finish"], []])
        work.sessionEnded()
        XCTAssertEqual(first.calls, ["finish", "sessionEnded"])
        XCTAssertEqual(idle.calls, ["sessionEnded"])
    }

    func testTheEndComesOnlyAfterTheWorkIsSaved() async {
        for (finishes, ends) in [(true, 1), (false, 0)] {
            let work = MacOpenWork()
            let keeper = Keeper(hasWork: true, finishes: finishes)
            work.register(keeper)
            var ended = 0
            await work.signOut {
                XCTAssertTrue(work.isSigningOut)
                XCTAssertEqual(keeper.calls, ["finish"])
                ended += 1
            }.value
            XCTAssertEqual(ended, ends)
            XCTAssertFalse(work.isSigningOut)
        }
    }

    private final class Keeper: MacWorkKeeping {

        let hasWork: Bool
        let finishes: Bool
        var calls: [String] = []

        init(hasWork: Bool, finishes: Bool) {
            self.hasWork = hasWork
            self.finishes = finishes
        }

        func finish() async -> Bool {
            calls.append("finish")
            return finishes
        }

        func sessionEnded() { calls.append("sessionEnded") }
    }
}
