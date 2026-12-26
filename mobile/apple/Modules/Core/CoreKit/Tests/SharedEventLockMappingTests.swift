import SharedSDK
import XCTest

@testable import CoreKit

/// Every reason an event's calendar decides, and every refusal it brings, reaches Swift.
final class SharedEventLockMappingTests: XCTestCase {

    func testEveryLockIsMapped() {
        let pairs: [(SharedSDK.EventLock, CoreKit.EventLock)] = [
            (.organizedByOthers, .organizedByOthers),
            (.readOnlyCalendar, .readOnlyCalendar),
            (.guestsInvited, .guestsInvited),
        ]
        for (kotlin, native) in pairs {
            XCTAssertEqual(CoreKit.EventLock(kotlin), native)
        }
        XCTAssertEqual(pairs.count, CoreKit.EventLock.allCases.count)
    }

    func testTheRefusalIsMapped() {
        XCTAssertEqual(CoreKit.LockRefusal(SharedSDK.LockRefusal.eventLocked), .eventLocked)
        XCTAssertEqual(CoreKit.LockRefusal(SharedSDK.LockRefusal.recordLocked), .recordLocked)
        XCTAssertEqual(CoreKit.LockRefusal.allCases.count, 2)
    }
}
