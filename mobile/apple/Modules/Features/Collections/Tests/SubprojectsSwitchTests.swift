import CoreKit
import XCTest

@testable import CollectionsFeature

/// "Only this project" on a project's page is on while the project does not stand for its subprojects.
final class SubprojectsSwitchTests: XCTestCase {

    // MARK: - Properties
    private func project(includeSubprojects: Bool) -> ProjectView {
        ProjectView(
            parent: nil, subprojects: [], includeSubprojects: includeSubprojects, closeOffer: nil, closing: false
        )
    }

    // MARK: - Tests
    @MainActor
    func testTheSwitchIsOffWhileTheProjectStandsForItsSubprojects() {
        let binding = SubprojectsSection.ownItemsOnly(of: project(includeSubprojects: true), send: { _ in })
        XCTAssertFalse(binding.wrappedValue)
    }

    @MainActor
    func testTheSwitchIsOnWhenTheProjectStandsForItselfAlone() {
        let binding = SubprojectsSection.ownItemsOnly(of: project(includeSubprojects: false), send: { _ in })
        XCTAssertTrue(binding.wrappedValue)
    }

    @MainActor
    func testTurningTheSwitchOnLeavesTheSubprojectsOut() {
        var sent: [ItemAction] = []
        let binding = SubprojectsSection.ownItemsOnly(of: project(includeSubprojects: true), send: { sent.append($0) })
        binding.wrappedValue = true
        XCTAssertEqual(sent, [.project(.setIncludeSubprojects(false))])
    }

    @MainActor
    func testTurningTheSwitchOffCountsTheSubprojectsAgain() {
        var sent: [ItemAction] = []
        let binding = SubprojectsSection.ownItemsOnly(of: project(includeSubprojects: false), send: { sent.append($0) })
        binding.wrappedValue = false
        XCTAssertEqual(sent, [.project(.setIncludeSubprojects(true))])
    }
}
