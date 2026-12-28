import SwiftUI
import XCTest

@testable import DesignSystem

/// The switch is on for the project alone, which is the shared layer's flag being off, in every list that has one.
final class OnlyThisProjectSwitchTests: XCTestCase {

    func testTheSwitchIsOffWhileTheListCountsTheSubprojectsAndOnWhenItDoesNot() {
        XCTAssertFalse(OnlyThisProjectSwitch.isOn(includeSubprojects: true))
        XCTAssertTrue(OnlyThisProjectSwitch.isOn(includeSubprojects: false))
    }

    func testTurningTheSwitchOnLeavesTheSubprojectsOutAndOffBringsThemBack() {
        XCTAssertFalse(OnlyThisProjectSwitch.includeSubprojects(whenOn: true))
        XCTAssertTrue(OnlyThisProjectSwitch.includeSubprojects(whenOn: false))
    }

    func testTheBindingReadsTheSwitchFromTheFlag() {
        XCTAssertFalse(OnlyThisProjectSwitch.binding(includeSubprojects: true, set: { _ in }).wrappedValue)
        XCTAssertTrue(OnlyThisProjectSwitch.binding(includeSubprojects: false, set: { _ in }).wrappedValue)
    }

    func testTheBindingWritesTheFlagFromTheSwitch() {
        var written: [Bool] = []
        let binding = OnlyThisProjectSwitch.binding(includeSubprojects: true, set: { written.append($0) })

        binding.wrappedValue = true
        binding.wrappedValue = false

        XCTAssertEqual(written, [false, true], "On leaves the subprojects out, and off counts them again")
    }
}
