import CoreKit
import Foundation
import XCTest

@testable import Alldots

/// A beginning of a pause that another beginning overtakes while the server records its pause.
@MainActor
extension AppPausePresenterTests {

    func testABeginningThatAnotherOvertookWhileItRecordedItsPauseEndsThatPause() async throws {
        let fixture = Fixture()
        fixture.backend.holdsStart = true
        let first = Task {
            await fixture.presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .nextAction)
        }
        try await eventually { fixture.backend.startCalls == 1 }
        fixture.backend.startAnswer = "pause-2"
        let second = Task {
            await fixture.presenter.begin(appName: "Reddit", appKey: "key.reddit", opening: .nextAction)
        }
        try await eventually { fixture.backend.startCalls == 2 }

        fixture.backend.releaseStart(0)
        await first.value
        XCTAssertNil(fixture.presenter.session, "The overtaken beginning sets nothing")
        try await eventually { fixture.backend.ended.count == 1 }
        XCTAssertEqual(fixture.backend.ended.first?.pauseId, "pause-1", "The pause it recorded is closed")
        XCTAssertEqual(fixture.backend.ended.first?.waitedSeconds, 0)
        XCTAssertEqual(fixture.backend.ended.first?.openedTarget, false)

        fixture.backend.releaseStart(1)
        await second.value
        XCTAssertEqual(fixture.presenter.session?.pauseId, "pause-2")
        XCTAssertEqual(fixture.backend.ended.count, 1, "The newer pause is still running")
    }
}
