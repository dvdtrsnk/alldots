@testable import AlldotsMac
import AppKit
import MacKit
import XCTest

@MainActor
final class MacTerminationTests: XCTestCase {

    func testTheAppQuitsAtOnceWithoutOpenWorkAndAsksTheAreasWithIt() async {
        let delegate = MacAppDelegate()
        let work = MacOpenWork()
        delegate.openWork = work
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateNow)
        let asked = expectation(description: "The area was asked to save its work")
        let keeper = Keeper { asked.fulfill() }
        work.register(keeper)
        XCTAssertEqual(delegate.applicationShouldTerminate(NSApp), .terminateLater)
        await fulfillment(of: [asked], timeout: 5)
    }

    private final class Keeper: MacWorkKeeping {

        let hasWork = true
        private let onFinish: () -> Void

        init(onFinish: @escaping () -> Void) {
            self.onFinish = onFinish
        }

        /// The person stays, or the test's own app would quit.
        func finish() async -> Bool {
            onFinish()
            return false
        }

        func sessionEnded() {}
    }
}
