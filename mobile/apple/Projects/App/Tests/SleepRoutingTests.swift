import XCTest

@testable import Alldots
@testable import CoreKit

/// What the app shares between the windows for the Sleep feature.
final class SleepRoutingTests: XCTestCase {

    @MainActor
    func testTwoCompositionsOverTheSameDeviceServicesShareThemAndOtherServicesAreApart() {
        let services = SharedDeviceNotifications(memoryWakeCodes: ["123"]).deviceServices
        let first = AppComposition(deviceServices: services, notifications: nil)
        let second = AppComposition(deviceServices: services, notifications: nil)
        let apart = AppComposition(
            deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices,
            notifications: nil
        )
        let firstSettings = first.models.makeWakeSettings()
        let secondSettings = second.models.makeWakeSettings()
        let apartSettings = apart.models.makeWakeSettings()

        XCTAssertEqual(firstSettings.state.codes, ["123"])
        XCTAssertEqual(secondSettings.state.codes, ["123"], "The windows share the one wake storage of the device")
        XCTAssertEqual(apartSettings.state.codes, [], "A composition holds no services but the ones it was given")
    }
}
