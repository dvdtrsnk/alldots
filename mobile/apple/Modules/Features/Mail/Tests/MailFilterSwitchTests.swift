import CoreKit
import XCTest

@testable import MailFeature

/// "Only this project" in the mail filter is on while the chosen project does not stand for its subprojects.
final class MailFilterSwitchTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheSwitchIsOffWhileTheProjectStandsForItsSubprojects() {
        let state = MailThreadsState(includeSubprojects: true)
        XCTAssertFalse(MailFilterSheet.ownThreadsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTheSwitchIsOnWhenTheProjectStandsForItselfAlone() {
        let state = MailThreadsState(includeSubprojects: false)
        XCTAssertTrue(MailFilterSheet.ownThreadsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTurningTheSwitchOnLeavesTheSubprojectsOut() {
        var sent: [MailThreadsAction] = []
        let state = MailThreadsState(includeSubprojects: true)
        MailFilterSheet.ownThreadsOnly(of: state, send: { sent.append($0) }).wrappedValue = true
        XCTAssertEqual(sent, [.setIncludeSubprojects(false)])
    }

    @MainActor
    func testTurningTheSwitchOffCountsTheSubprojectsAgain() {
        var sent: [MailThreadsAction] = []
        let state = MailThreadsState(includeSubprojects: false)
        MailFilterSheet.ownThreadsOnly(of: state, send: { sent.append($0) }).wrappedValue = false
        XCTAssertEqual(sent, [.setIncludeSubprojects(true)])
    }
}
