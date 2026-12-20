import Foundation
import XCTest

@testable import Alldots

/// Which scene shows the unknown app screen, and when it ends.
@MainActor
final class UnknownAppPresenterTests: XCTestCase {

    func testNothingIsClaimedWhileNoScreenIsAskedFor() {
        let presenter = UnknownAppPresenter()
        presenter.claim(scene: UUID())
        XCTAssertNil(presenter.scene)
    }

    func testTheFirstSceneThatClaimsItShowsTheScreenAndNoOtherDoes() {
        let presenter = UnknownAppPresenter()
        let first = UUID()
        presenter.present(appName: "Stocks Pro")
        presenter.claim(scene: first)
        presenter.claim(scene: UUID())
        XCTAssertEqual(presenter.scene, first)
        XCTAssertEqual(presenter.appName, "Stocks Pro")
    }

    func testClosingEndsTheScreenAndFreesTheNextRequestForAScene() {
        let presenter = UnknownAppPresenter()
        presenter.present(appName: "Stocks Pro")
        presenter.claim(scene: UUID())

        presenter.dismiss()

        XCTAssertNil(presenter.appName)
        XCTAssertNil(presenter.scene)
        let next = UUID()
        presenter.present(appName: "Other")
        presenter.claim(scene: next)
        XCTAssertEqual(presenter.scene, next)
    }

    func testASecondRequestChangesTheNameOfTheScreenAlreadyShown() {
        let presenter = UnknownAppPresenter()
        let scene = UUID()
        presenter.present(appName: "Stocks Pro")
        presenter.claim(scene: scene)
        presenter.present(appName: "Other")
        XCTAssertEqual(presenter.appName, "Other")
        XCTAssertEqual(presenter.scene, scene)
    }
}
